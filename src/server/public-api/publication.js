import { randomUUID } from 'node:crypto'
import { fields, isText, isUuid, one, reply, requireValue } from './common.js'
import { requireParticipant, roomById } from '../store/postgres/participants.js'
import { publicationChange, publicationView, publishedEntry, publishedList, readPublication } from '../store/postgres/publication.js'
import { readRecoveryGrant } from '../store/postgres/moderation.js'
import { hasContactDetails } from '../publication/privacy.js'

function visitorPreview(entry, listing = false) {
  const { title, aliases, summary, outcome, ratio, excerpts } = entry.preview
  const content = { public_id: entry.public_id, title, aliases,
    summary: listing ? Array.from(summary).slice(0, 140).join('') : summary, outcome, ratio }
  return listing ? { ...content, published_at: entry.published_at } :
    { ...content, excerpts: excerpts.map(({ excerpt_id, text }) => ({ excerpt_id, text })) }
}

async function createRevision(ctx, room, current, now) {
  const { client, input } = ctx
  fields(input, ['request_id', 'expected_revision_id', 'title', 'aliases', 'summary', 'excerpts'])
  requireValue(isUuid(input.request_id) && (input.expected_revision_id === null || isUuid(input.expected_revision_id)))
  fields(input.aliases, ['a', 'b'])
  requireValue(isText(input.title, 100) && isText(input.summary, 500) &&
    isText(input.aliases.a, 24) && isText(input.aliases.b, 24) && Array.isArray(input.excerpts) && input.excerpts.length <= 6)
  requireValue(![input.title, input.summary, input.aliases.a, input.aliases.b].some(hasContactDetails))
  const seen = await one(client, 'SELECT id FROM publication_revision WHERE case_id=$1 AND request_id=$2',
    [room.id, input.request_id])
  if (seen) {
    requireValue(seen.id === current?.revision_id, 'PUBLICATION_STALE')
    return reply(200, await publicationView(client, room.id))
  }
  requireValue((current?.revision_id ?? null) === input.expected_revision_id, 'PUBLICATION_STALE')
  const row = await one(client, 'SELECT j.verdict,s.data FROM evaluation_job j JOIN close_snapshot s ON s.id=j.close_id ' +
    "WHERE j.case_id=$1 AND j.status='completed'", [room.id])
  requireValue(row?.verdict && now >= room.deadline_at.getTime() + 15_000, 'STATE_CONFLICT')
  const allowedRefs = new Set(row.verdict.issues.flatMap(issue => issue.ref_ids))
  const excerpts = input.excerpts.map(item => {
    fields(item, ['source_ref_id', 'text'])
    requireValue(allowedRefs.has(item.source_ref_id) && isText(item.text, 200) && !hasContactDetails(item.text))
    return { excerpt_id: randomUUID(), source_ref_id: item.source_ref_id, text: item.text }
  })
  if (current?.status === 'published') {
    await publicationChange(client, room, current.revision_id, 'superseded', now)
  }
  const preview = { title: input.title, aliases: input.aliases, summary: input.summary, excerpts,
    outcome: row.verdict.outcome, ratio: row.verdict.ratio }
  const id = randomUUID()
  await client.query('INSERT INTO publication_revision VALUES ($1,$2,$3,$4,$5,$6)',
    [id, room.id, randomUUID(), input.request_id, preview, new Date(now)])
  await client.query("INSERT INTO publication_state (case_id,revision_id,status) VALUES ($1,$2,'awaiting_consent') " +
    "ON CONFLICT (case_id) DO UPDATE SET revision_id=EXCLUDED.revision_id,status='awaiting_consent'," +
    'version=publication_state.version+1,published_at=NULL', [room.id, id])
  await publicationChange(client, room, id, 'revision.created', now)
  return reply(201, await publicationView(client, room.id))
}

export async function casePublication(ctx) {
  const { client, caseId, request, method, tail, input } = ctx
  const room = await roomById(client, caseId, method !== 'GET')
  requireValue(room, 'NOT_FOUND')
  const now = await ctx.now()
  const grant = method === 'GET' || tail.endsWith('/withdraw') ? await readRecoveryGrant(client, request, caseId, now) : null
  const side = grant?.side ?? await requireParticipant(client, request, caseId, now)
  if (method === 'GET') return reply(200, await publicationView(client, caseId, Boolean(grant)))
  const current = await readPublication(client, caseId)
  if (tail.endsWith('/revisions')) return createRevision(ctx, room, current, now)
  fields(input, ['revision_id', 'request_id'])
  requireValue(isUuid(input.revision_id) && isUuid(input.request_id))
  requireValue(current?.revision_id === input.revision_id, 'PUBLICATION_STALE')
  if (tail.endsWith('/withdraw')) {
    if (!['withdrawn', 'moderation_hidden'].includes(current.status)) {
      await client.query("UPDATE publication_state SET status='withdrawn',version=version+1,published_at=NULL WHERE case_id=$1",
        [caseId])
      await publicationChange(client, room, current.revision_id, 'withdrawn', now)
    }
  } else {
    requireValue(['awaiting_consent', 'published'].includes(current.status), 'PUBLICATION_STALE')
    await client.query('INSERT INTO publication_consent VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [current.revision_id, side, input.request_id, new Date(now)])
    const confirmed = await one(client, 'SELECT count(*)::int AS count FROM publication_consent WHERE revision_id=$1',
      [current.revision_id])
    if (confirmed.count === 2 && current.status !== 'published') {
      await client.query("UPDATE publication_state SET status='published',published_at=$2,version=version+1 WHERE case_id=$1",
        [caseId, new Date(now)])
      await publicationChange(client, room, current.revision_id, 'published', now)
    }
  }
  return reply(200, await publicationView(client, caseId, Boolean(grant)))
}

export async function publicVerdicts(ctx) {
  const { client, publicId, excerptId, params } = ctx
  if (publicId) {
    requireValue(await ctx.publicationReady(), 'NOT_FOUND')
    const data = await publishedEntry(client, publicId)
    requireValue(data, 'NOT_FOUND')
    if (excerptId) {
      const excerpt = data.preview.excerpts.find(item => item.excerpt_id === excerptId)
      requireValue(excerpt, 'NOT_FOUND')
      return reply(200, { excerpt_id: excerpt.excerpt_id, text: excerpt.text })
    }
    return reply(200, visitorPreview(data))
  }
  if (!await ctx.publicationReady()) return reply(200, { items: [], next_cursor: null })
  const count = params.get('limit') ?? '20'
  requireValue(/^\d{1,2}$/.test(count) && +count > 0 && +count <= 50)
  const opaque = params.get('cursor')
  let cursor = null
  if (opaque) {
    requireValue(/^[A-Za-z0-9_-]{1,150}$/.test(opaque))
    try { cursor = JSON.parse(Buffer.from(opaque, 'base64url').toString('utf8')) } catch {}
    requireValue(Array.isArray(cursor) && cursor.length === 2 && typeof cursor[0] === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(cursor[0]) && Number.isFinite(Date.parse(cursor[0])) &&
      isUuid(cursor[1]))
  }
  const rows = await publishedList(client, cursor, +count)
  const page = rows.slice(0, +count)
  const last = page.at(-1)
  return reply(200, { items: page.map(row => visitorPreview(row, true)), next_cursor: rows.length > +count
    ? Buffer.from(JSON.stringify([last.published_at.toISOString(), last.public_id])).toString('base64url') : null })
}
