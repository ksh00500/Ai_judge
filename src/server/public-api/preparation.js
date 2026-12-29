import { randomInt, randomUUID } from 'node:crypto'
import { addMs, constantMatch, digestToken, fields, isText, isToken, isUuid, one, positiveInt, randomToken, reply,
  requireValue, sessionCookie } from './common.js'
import { newPreparation, participantCookie, preparationOf, readSession, requireParticipant, roomById,
  roomView } from '../store/postgres/participants.js'
import { reserveSeat, admitPair } from './membership.js'
import { balance } from '../store/postgres/tickets.js'
import { addEvent, appendMessage } from '../store/postgres/debate.js'
import { DEFAULT_PUBLIC_ROUND_SECONDS, LEGACY_PUBLIC_ROUND_SECONDS, PUBLIC_ROUND_CHOICES, STYLES } from '../../shared/contracts/protocol.js'

const PUBLIC_ROOM_WINDOW_MS = 86_400_000
const PUBLIC_ROOM_LIMIT = 30
const roomOrders = {
  newest: 'c.created_at DESC, c.id DESC',
  oldest: 'c.created_at ASC, c.id ASC',
  shortest: 'round_seconds ASC, c.created_at DESC, c.id DESC',
  longest: 'round_seconds DESC, c.created_at DESC, c.id DESC'
}

function roomFilters(params) {
  for (const key of params.keys()) {
    requireValue(['judge', 'seconds', 'sort', 'q'].includes(key) && params.getAll(key).length === 1)
  }
  const judge = params.get('judge')
  const seconds = params.get('seconds')
  const sort = params.get('sort') ?? 'newest'
  const query = (params.get('q') ?? '').trim().replace(/\s+/gu, ' ')
  requireValue(judge === null || STYLES.includes(judge))
  requireValue(seconds === null || PUBLIC_ROUND_CHOICES.some(value => String(value) === seconds))
  requireValue(Object.hasOwn(roomOrders, sort))
  requireValue(!query || isText(query, 80))
  return { judge, seconds, query, order: roomOrders[sort] }
}

export async function sessionRequest(ctx) {
  fields(ctx.input, [])
  const { client, request } = ctx
  const now = await ctx.now()
  const id = await readSession(client, request, now)
  if (ctx.tail === '/logout') {
    if (id) await client.query('DELETE FROM browser_session WHERE id=$1', [id])
    return reply(204, undefined, { 'Set-Cookie': sessionCookie(participantCookie, '', 0) })
  }
  if (id) {
    const found = await one(client, 'SELECT expires_at FROM browser_session WHERE id=$1', [id])
    return reply(200, { expires_at: found.expires_at })
  }
  const token = randomToken()
  const expiry = addMs(now, 86_400_000)
  await client.query('INSERT INTO browser_session VALUES ($1,$2)', [digestToken(token), expiry])
  return reply(201, { expires_at: expiry }, { 'Set-Cookie': sessionCookie(participantCookie, token, 86400) })
}

export async function createCase(ctx) {
  const { client, request, input } = ctx
  const now = await ctx.now()
  const owner = await readSession(client, request, now)
  requireValue(owner, ctx.membership ? 'LOGIN_REQUIRED' : 'SESSION_REQUIRED')
  fields(input, ['create_id', 'title'], ['listed_publicly', 'round_seconds', ...(ctx.membership ? ['judge_style'] : [])])
  const judge = Object.hasOwn(input, 'judge_style') ? input.judge_style : 'standard'
  requireValue(['standard', 'gamer', 'detective'].includes(judge))
  const listedPublicly = Object.hasOwn(input, 'listed_publicly') ? input.listed_publicly : false
  const explicitDuration = Object.hasOwn(input, 'round_seconds')
  const roundSeconds = explicitDuration ? input.round_seconds : DEFAULT_PUBLIC_ROUND_SECONDS
  requireValue(isUuid(input.create_id) && isText(input.title, 100) && typeof listedPublicly === 'boolean' &&
    PUBLIC_ROUND_CHOICES.includes(roundSeconds))
  const created = await one(client, 'INSERT INTO debate_case (id,owner_id,create_id,create_title,created_at,listed_publicly) ' +
    'VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (owner_id, create_id) DO NOTHING RETURNING *',
  [randomUUID(), owner, input.create_id, input.title, new Date(now), listedPublicly])
  if (!created) {
    const prior = await one(client, 'SELECT * FROM debate_case WHERE owner_id=$1 AND create_id=$2',
      [owner, input.create_id])
    const initial = await one(client, 'SELECT data FROM preparation_revision WHERE case_id=$1 AND revision=1',
      [prior.id])
    const legacyReplay = !explicitDuration && initial?.data.round_seconds === undefined
    requireValue(initial && (!ctx.membership || initial.data.judge_style === judge) && prior.create_title === input.title && prior.listed_publicly === listedPublicly &&
      (legacyReplay || (initial.data.round_seconds ?? LEGACY_PUBLIC_ROUND_SECONDS) === roundSeconds), 'STATE_CONFLICT')
    return reply(200, await roomView(client, prior, 'A', now))
  }
  if (ctx.membership) await reserveSeat(client, owner, now)
  await client.query("INSERT INTO participant VALUES ($1,'A',$2)", [created.id, owner])
  const initial = { ...newPreparation(input.title, roundSeconds), judge_style: judge }
  await client.query('INSERT INTO preparation_revision VALUES ($1,1,$2)', [created.id, initial])
  return reply(201, await roomView(client, created, 'A', now))
}

export async function listPublicRooms(ctx) {
  const { client, request } = ctx
  const filters = ctx.membership && roomFilters(ctx.params)
  const now = await ctx.now()
  const id = await readSession(client, request, now)
  if (ctx.membership) {
    // Only a fixed order clause is interpolated. strpos treats % and _ as literal title characters.
    const { rows } = await client.query(`
      SELECT c.id AS case_id, prep.data->>'title' AS title, prep.data->>'judge_style' AS judge_style,
        (prep.data->>'round_seconds')::integer AS round_seconds
      FROM debate_case c
      JOIN preparation_revision prep ON prep.case_id=c.id AND prep.revision=c.revision
      JOIN member_account m ON m.id=c.owner_id
      WHERE c.listed_publicly AND c.phase='preparing' AND c.created_at>$2 AND c.owner_id IS DISTINCT FROM $3
        AND ($4::text IS NULL OR prep.data->>'judge_style'=$4)
        AND ($5::integer IS NULL OR (prep.data->>'round_seconds')::integer=$5)
        AND ($6::text='' OR strpos(lower(regexp_replace(prep.data->>'title', '[[:space:]]+', ' ', 'g')), lower($6))>0)
        AND NOT EXISTS (SELECT 1 FROM participant b WHERE b.case_id=c.id AND b.side='B')
        AND EXISTS (SELECT 1 FROM ticket_balance(c.owner_id,$1::timestamptz) t WHERE t.free+t.extra>0)
      ORDER BY ${filters.order} LIMIT ${PUBLIC_ROOM_LIMIT + 1}
    `, [new Date(now), new Date(now - PUBLIC_ROOM_WINDOW_MS), id, filters.judge, filters.seconds, filters.query])
    if (rows.length > PUBLIC_ROOM_LIMIT) return reply(200, { rooms: rows.slice(0, PUBLIC_ROOM_LIMIT), has_more: true })
    return reply(200, { rooms: rows })
  }
  requireValue(id, 'SESSION_REQUIRED')
  const { rows } = await client.query(`
    SELECT c.id AS case_id, prep.data->>'title' AS title
    FROM debate_case c
    JOIN preparation_revision prep ON prep.case_id=c.id AND prep.revision=c.revision
    JOIN browser_session host ON host.id=c.owner_id AND host.expires_at>$1
    WHERE c.listed_publicly AND c.phase='preparing' AND c.created_at>$2 AND c.owner_id<>$3
      AND NOT EXISTS (SELECT 1 FROM participant b WHERE b.case_id=c.id AND b.side='B')
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT 30
  `, [new Date(now), new Date(now - PUBLIC_ROOM_WINDOW_MS), id])
  return reply(200, { rooms: rows })
}

export async function joinByCode(ctx) {
  fields(ctx.input, ['code'])
  const code = typeof ctx.input.code === 'string' ? ctx.input.code.trim().toUpperCase() : ''
  requireValue(/^[A-Z2-9]{8}$/.test(code), 'NOT_FOUND')
  const hash = digestToken(code)
  requireValue(await readSession(ctx.client, ctx.request, await ctx.now()), 'LOGIN_REQUIRED')
  const row = await one(ctx.client, 'SELECT case_id FROM member_room_code WHERE code_hash=$1', [hash])
  requireValue(row, 'NOT_FOUND')
  // Lock and re-check after lookup: the host may have rotated the invite.
  const room = await roomById(ctx.client, row.case_id, true)
  requireValue(room, 'NOT_FOUND')
  return joinCase({ ...ctx, tail: '/join-code', codeHash: hash }, room, await ctx.now())
}

async function joinCase(ctx, room, now) {
  const fromList = ctx.tail === '/join-public'
  fields(ctx.input, fromList ? [] : ctx.codeHash ? ['code'] : ['invite_code'])
  const { client } = ctx
  const id = await readSession(client, ctx.request, now)
  requireValue(id, ctx.membership ? 'LOGIN_REQUIRED' : 'SESSION_REQUIRED')
  if (fromList) requireValue(room.listed_publicly, 'NOT_FOUND')
  const existing = await one(client, "SELECT session_id FROM participant WHERE case_id=$1 AND side='B'", [room.id])
  if (existing?.session_id === id) return reply(200, await roomView(client, room, 'B', now))
  requireValue(!existing && id !== room.owner_id && room.phase === 'preparing', 'NOT_FOUND')
  if (ctx.membership) {
    requireValue(room.created_at.getTime() > now - PUBLIC_ROOM_WINDOW_MS &&
      await one(client, 'SELECT 1 FROM member_account WHERE id=$1', [room.owner_id]), 'NOT_FOUND')
    await reserveSeat(client, id, now)
  } else {
    requireValue(!await one(client, 'SELECT 1 FROM member_account WHERE id=$1', [room.owner_id]), 'NOT_FOUND')
  }
  if (ctx.codeHash) {
    requireValue(await one(client, `SELECT 1 FROM member_room_code k JOIN participant_invite i USING(case_id)
      WHERE k.case_id=$1 AND k.code_hash=$2 AND i.consumed_at IS NULL AND i.expires_at>$3`,
    [room.id, ctx.codeHash, new Date(now)]), 'NOT_FOUND')
  } else if (fromList && !ctx.membership) {
    requireValue(room.created_at.getTime() > now - PUBLIC_ROOM_WINDOW_MS, 'NOT_FOUND')
    const host = await one(client, 'SELECT 1 FROM browser_session WHERE id=$1 AND expires_at>$2',
      [room.owner_id, new Date(now)])
    requireValue(host, 'NOT_FOUND')
  } else if (!fromList) {
    const invitation = await one(client, 'SELECT * FROM participant_invite WHERE case_id=$1', [room.id])
    requireValue(isToken(ctx.input.invite_code) && invitation && !invitation.consumed_at &&
      invitation.expires_at.getTime() > now && constantMatch(digestToken(ctx.input.invite_code), invitation.token_hash),
    'NOT_FOUND')
  }
  await client.query("INSERT INTO participant VALUES ($1,'B',$2)", [room.id, id])
  await client.query('UPDATE participant_invite SET consumed_at=$2 WHERE case_id=$1', [room.id, new Date(now)])
  await addEvent(client, room, 'preparation.updated', { preparation_revision: room.revision, phase: room.phase }, now)
  return reply(200, await roomView(client, room, 'B', now))
}

async function issueInvite(ctx, room, side, now) {
  fields(ctx.input, [])
  requireValue(side === 'A', 'ACTION_FORBIDDEN')
  requireValue(room.phase === 'preparing' && !(await one(ctx.client,
    "SELECT side FROM participant WHERE case_id=$1 AND side='B'", [room.id])), 'STATE_CONFLICT')
  const code = randomToken()
  const expires = addMs(now, 3_600_000)
  await ctx.client.query('INSERT INTO participant_invite VALUES ($1,$2,$3,NULL) ON CONFLICT (case_id) ' +
    'DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,consumed_at=NULL',
  [room.id, digestToken(code), expires])
  if (ctx.membership) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    const roomCode = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
    await ctx.client.query(`INSERT INTO member_room_code(case_id,code_hash) VALUES ($1,$2)
      ON CONFLICT (case_id) DO UPDATE SET code_hash=EXCLUDED.code_hash`, [room.id, digestToken(roomCode)])
    return reply(201, { invite_code: code, room_code: roomCode, expires_at: expires })
  }
  return reply(201, { invite_code: code, expires_at: expires })
}

export async function casePreparation(ctx) {
  const { client, request, tail, input } = ctx
  const room = await roomById(client, ctx.caseId, ctx.method !== 'GET')
  requireValue(room, 'NOT_FOUND')
  const now = await ctx.now()
  if (tail === '/join' || tail === '/join-public') return joinCase(ctx, room, now)
  const side = await requireParticipant(client, request, room.id, now)
  if (ctx.membership && room.phase === 'preparing') {
    requireValue(room.created_at.getTime() > now - PUBLIC_ROOM_WINDOW_MS &&
      await one(client, 'SELECT 1 FROM member_account WHERE id=$1', [room.owner_id]), 'NOT_FOUND')
  }
  if (ctx.method === 'GET') return reply(200, await roomView(client, room, side, now))
  if (tail === '/leave') {
    fields(input, [])
    requireValue(room.phase === 'preparing', 'STATE_CONFLICT')
    await client.query('SELECT leave_waiting_seat($1,$2)', [room.id, await readSession(client, request, now)])
    if (side === 'B') {
      const old = await preparationOf(client, room)
      const clean = { ...newPreparation(old.title, old.round_seconds), judge_style: old.judge_style, revision: ++room.revision }
      await client.query('INSERT INTO preparation_revision VALUES ($1,$2,$3)', [room.id, room.revision, clean])
      await client.query('UPDATE debate_case SET revision=$2 WHERE id=$1', [room.id, room.revision])
      await addEvent(client, room, 'preparation.updated', { preparation_revision: room.revision, phase: room.phase }, now)
    }
    return reply(204)
  }
  if (tail === '/invite') return issueInvite(ctx, room, side, now)
  const prep = await preparationOf(client, room)
  const roundSeconds = prep.round_seconds ?? LEGACY_PUBLIC_ROUND_SECONDS
  const current = () => roomView(client, room, side, now)
  if (tail === '/readiness/me') {
    fields(input, ['preparation_revision', 'ready'], ctx.membership ? ['opening_text', 'use_extra'] : ['opening_text'])
    requireValue(positiveInt(input.preparation_revision) && typeof input.ready === 'boolean')
    if (room.phase !== 'preparing') {
      requireValue(input.preparation_revision === prep.revision && input.ready === prep.ready[side], 'STATE_CONFLICT')
      return reply(200, await current())
    }
    requireValue(input.preparation_revision === prep.revision, 'REVISION_CONFLICT')
    if (input.ready) requireValue(isText(input.opening_text, 2000))
    prep.opening ??= { A: null, B: null }
    // An old preparing room may have a ready flag without a submitted opinion.
    for (const participant of ['A', 'B']) {
      if (!prep.opening[participant]) prep.ready[participant] = false
    }
    const opening = input.ready ? input.opening_text : null
    if (prep.ready[side] === input.ready && prep.opening[side] === opening) return reply(200, await current())
    if (ctx.membership && input.ready) {
      const { free, extra } = await balance(client, await readSession(client, request, now), now)
      requireValue(free || extra > 0, 'NO_TICKETS')
      requireValue(free || input.use_extra === true, 'STATE_CONFLICT')
    }
    prep.ready[side] = input.ready
    prep.opening[side] = opening
  } else {
    requireValue(room.phase === 'preparing', 'STATE_CONFLICT')
    if (tail === '/common-confirmation/me') {
      fields(input, ['common_revision', 'confirmed'])
      requireValue(positiveInt(input.common_revision) && typeof input.confirmed === 'boolean')
      requireValue(prep.common_text && input.common_revision === prep.common_revision, 'REVISION_CONFLICT')
      if (prep.confirmed[side] === input.confirmed) return reply(200, await current())
      prep.confirmed[side] = input.confirmed
      prep.ready = { A: false, B: false }
    } else {
      fields(input, ['expected_revision'], ['title', 'judge_style', 'third_party', 'common_text', 'round_seconds'])
      requireValue(positiveInt(input.expected_revision))
      requireValue(input.expected_revision === prep.revision, 'REVISION_CONFLICT')
      if ('title' in input || 'judge_style' in input || 'round_seconds' in input) requireValue(side === 'A', 'ACTION_FORBIDDEN')
      if ('title' in input) requireValue(isText(input.title, 100))
      if ('judge_style' in input) requireValue(['standard', 'gamer', 'detective'].includes(input.judge_style))
      if ('common_text' in input) requireValue(input.common_text === null || isText(input.common_text, 4000))
      if ('round_seconds' in input) requireValue(PUBLIC_ROUND_CHOICES.includes(input.round_seconds))
      let third = input.third_party
      if (third != null) {
        fields(third, ['text', 'author_relationship'])
        requireValue(isText(third.text, 4000) && isText(third.author_relationship, 100))
        third = { text: third.text, author_relationship: third.author_relationship, submitted_by: side }
      }
      const next = { ...prep }
      for (const key of ['title', 'judge_style', 'common_text', 'round_seconds']) if (key in input) next[key] = input[key]
      if ('third_party' in input) next.third_party = third
      const sameThird = next.third_party?.text === prep.third_party?.text &&
        next.third_party?.author_relationship === prep.third_party?.author_relationship &&
        next.third_party?.submitted_by === prep.third_party?.submitted_by
      if (next.title === prep.title && next.judge_style === prep.judge_style &&
          (next.round_seconds ?? LEGACY_PUBLIC_ROUND_SECONDS) === roundSeconds &&
          next.common_text === prep.common_text && sameThird) {
        return reply(200, await current())
      }
      if (next.common_text !== prep.common_text) {
        next.common_revision += 1
        next.confirmed = { A: false, B: false }
      }
      next.ready = { A: false, B: false }
      next.revision = ++room.revision
      await client.query('INSERT INTO preparation_revision VALUES ($1,$2,$3)', [room.id, room.revision, next])
      await client.query('UPDATE debate_case SET revision=$2 WHERE id=$1', [room.id, room.revision])
      await addEvent(client, room, 'preparation.updated', { preparation_revision: room.revision, phase: room.phase }, now)
      return reply(200, await current())
    }
  }
  await client.query('UPDATE preparation_revision SET data=$3 WHERE case_id=$1 AND revision=$2',
    [room.id, room.revision, prep])
  if (prep.ready.A && prep.ready.B) {
    if (ctx.membership) await admitPair(ctx, room, now)
    room.phase = 'live'
    room.started_at = new Date(now)
    room.deadline_at = addMs(now, roundSeconds * 1000)
    await client.query("UPDATE debate_case SET phase='live',started_at=$2,deadline_at=$3 WHERE id=$1",
      [room.id, room.started_at, room.deadline_at])
    await addEvent(client, room, 'debate.started', { started_at: room.started_at, deadline_at: room.deadline_at }, now)
    for (const participant of ['A', 'B']) {
      await appendMessage(client, room, participant, randomUUID(), prep.opening[participant], now)
    }
  } else {
    await addEvent(client, room, 'preparation.updated', { preparation_revision: room.revision, phase: room.phase }, now)
  }
  return reply(200, await current())
}
