import { one } from '../../public-api/common.js'
import { addEvent } from './debate.js'

export async function readPublication(client, caseId) {
  return one(client, 'SELECT s.*,r.public_id,r.preview FROM publication_state s JOIN publication_revision r ' +
    'ON r.id=s.revision_id WHERE s.case_id=$1', [caseId])
}

export async function publicationView(client, caseId, limited = false) {
  const current = await readPublication(client, caseId)
  if (!current) return { status: 'not_prepared', revision_id: null, version: 0, preview: null,
    consents: { A: false, B: false }, public_id: null }
  const publicId = current.status === 'published' ? current.public_id : null
  if (limited) return { status: current.status, revision_id: current.revision_id, version: current.version, public_id: publicId }
  const { rows } = await client.query('SELECT side FROM publication_consent WHERE revision_id=$1', [current.revision_id])
  const consents = { A: false, B: false }
  if (current.status === 'awaiting_consent' || current.status === 'published') {
    for (const row of rows) consents[row.side] = true
  }
  return { status: current.status, revision_id: current.revision_id, version: current.version,
    preview: current.preview, consents, public_id: publicId }
}

export async function publicationChange(client, room, revision, action, now) {
  await client.query('INSERT INTO publication_event (case_id,revision_id,action,happened_at) VALUES ($1,$2,$3,$4)',
    [room.id, revision, action, new Date(now)])
  const state = await readPublication(client, room.id)
  await addEvent(client, room, 'publication.updated', {
    revision_id: state.revision_id, status: state.status, version: state.version
  }, now)
}

export async function publishedEntry(client, publicId) {
  return one(client, "SELECT s.*,r.public_id,r.preview FROM publication_state s JOIN publication_revision r " +
    "ON r.id=s.revision_id WHERE r.public_id=$1 AND s.status='published'", [publicId])
}

export async function publishedList(client, cursor, limit) {
  const { rows } = await client.query("SELECT r.public_id,r.preview,s.published_at FROM publication_state s " +
    "JOIN publication_revision r ON r.id=s.revision_id WHERE s.status='published' AND " +
    '($1::timestamptz IS NULL OR (s.published_at,r.public_id)<($1::timestamptz,$2::uuid)) ' +
    'ORDER BY s.published_at DESC,r.public_id DESC LIMIT $3', [cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1])
  return rows
}
