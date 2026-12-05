import { randomUUID } from 'node:crypto'
import { fields, isText, isUuid, one, positiveInt, reply, requireValue } from './common.js'
import { roomById } from '../store/postgres/participants.js'
import { publicationChange, publishedEntry, readPublication } from '../store/postgres/publication.js'

async function reportPublication(ctx, now) {
  const { client, publicId, input } = ctx
  fields(input, ['request_id','category'], ['note'])
  requireValue(isUuid(input.request_id) && ['privacy','abuse','other'].includes(input.category) &&
    (input.note === undefined || isText(input.note, 500)))
  const prior = await one(client, 'SELECT id FROM report WHERE public_id=$1 AND request_id=$2', [publicId, input.request_id])
  if (prior) return reply(200, { report_id: prior.id, received: true })
  requireValue(await ctx.publicationReady(), 'NOT_FOUND')
  const publicEntry = await publishedEntry(client, publicId)
  requireValue(publicEntry, 'NOT_FOUND')
  await roomById(client, publicEntry.case_id, true)
  requireValue(await publishedEntry(client, publicId), 'NOT_FOUND')
  const id = randomUUID()
  const report = await one(client, 'INSERT INTO report (id,case_id,public_id,revision_id,request_id,category,note,received_at) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(public_id,request_id) DO NOTHING RETURNING id',
  [id, publicEntry.case_id, publicId, publicEntry.revision_id, input.request_id, input.category, input.note ?? null, new Date(now)])
  if (report) return reply(201, { report_id: report.id, received: true })
  const existing = await one(client, 'SELECT id FROM report WHERE public_id=$1 AND request_id=$2',
    [publicId, input.request_id])
  return reply(200, { report_id: existing.id, received: true })
}

export async function moderationRoute(ctx) {
  const { client, input, request, reportId, params, publicId } = ctx
  const now = await ctx.now()
  if (publicId) return reportPublication(ctx, now)
  const operator = await ctx.authorizeOperator(request)
  requireValue(typeof operator === 'string' && isText(operator, 120), 'ACTION_FORBIDDEN')
  if (!reportId) {
    const filter = params.get('status')
    const cursor = params.get('cursor')
    const limit = params.get('limit') ?? '20'
    requireValue((!filter || ['pending','hidden','dismissed'].includes(filter)) && (!cursor || isUuid(cursor)) &&
      /^\d{1,2}$/.test(limit) && +limit > 0 && +limit <= 50)
    const { rows } = await client.query('SELECT r.id AS report_id,r.public_id,r.revision_id,r.category,r.note,r.status,' +
      'r.version,r.received_at, CASE WHEN p.revision_id=r.revision_id THEN p.status ELSE NULL END AS publication_status ' +
      'FROM report r LEFT JOIN publication_state p ON p.case_id=r.case_id WHERE ($1::text IS NULL OR r.status=$1) ' +
      'AND ($2::uuid IS NULL OR (r.received_at,r.id)<(SELECT received_at,id FROM report WHERE id=$2)) ' +
      'ORDER BY r.received_at DESC,r.id DESC LIMIT $3', [filter ?? null, cursor ?? null, +limit + 1])
    const page = rows.slice(0, +limit)
    return reply(200, { items: page, next_cursor: rows.length > +limit ? page.at(-1).report_id : null })
  }
  fields(input, ['request_id','expected_version','action','reason'])
  requireValue(isUuid(input.request_id) && positiveInt(input.expected_version) &&
    ['hide','dismiss'].includes(input.action) && isText(input.reason,500))
  const row = await one(client, 'SELECT case_id FROM report WHERE id=$1', [reportId])
  requireValue(row, 'NOT_FOUND')
  const room = await roomById(client, row.case_id, true)
  const report = await one(client, 'SELECT * FROM report WHERE id=$1 FOR UPDATE', [reportId])
  const duplicate = await one(client, 'SELECT result FROM moderation_action WHERE report_id=$1 AND request_id=$2',
    [reportId, input.request_id])
  if (duplicate) return reply(200, duplicate.result)
  requireValue(report.version === input.expected_version, 'REVISION_CONFLICT')
  requireValue(report.status === 'pending', 'STATE_CONFLICT')
  const published = await readPublication(client, room.id)
  let publicationStatus = published?.revision_id === report.revision_id ? published.status : null
  if (input.action === 'hide' && publicationStatus === 'published') {
    await client.query("UPDATE publication_state SET status='moderation_hidden',version=version+1,published_at=NULL WHERE case_id=$1", [room.id])
    await publicationChange(client, room, report.revision_id, 'moderation_hidden', now)
    publicationStatus = 'moderation_hidden'
  }
  const status = input.action === 'hide' ? 'hidden' : 'dismissed'
  const result = { report_id: reportId, status, publication_status: publicationStatus,
    version: report.version + 1, resolved_at: new Date(now) }
  await client.query('UPDATE report SET status=$2,version=version+1 WHERE id=$1', [reportId, status])
  await client.query('INSERT INTO moderation_action VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [reportId,input.request_id,operator,input.action,input.reason,new Date(now),result])
  return reply(200, result)
}
