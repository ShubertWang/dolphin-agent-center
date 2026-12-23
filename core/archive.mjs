import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import flow from './flow.js'

export const threadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function codexHome() {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

// Use one read-only connection and prepared statement for the entire board refresh.
function withIndex(home, visit) {
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    const query = db.prepare(`
      WITH target AS (SELECT COALESCE((SELECT project_id FROM project_idempotency_keys WHERE key=?), ?) expected)
      SELECT archived, is_pinned, project_id, created_at_ms, name, expected,
        EXISTS(SELECT 1 FROM project_roots r WHERE r.project_id=expected AND r.path=threads.cwd) inRoot
      FROM threads, target WHERE id=?`)
    return visit(t => identity(t, query.get(t.project, t.project, t.thread)))
  } finally {
    db.close()
  }
}

function identity(ticket, row) {
  if (!row || ![0, 1].includes(row.archived) || ![0, 1].includes(row.is_pinned)) return
  const claim = ticket.events.find(e => e.action === 'claim')
  const bind = ticket.events.find(e => e.action === 'bind')
  // Legacy Desktop threads may lack a project ID. Also verify the exact root,
  // ticket marker and creation time within this ticket's claim-to-bind window.
  const createdHere = row.created_at_ms >= (ticket.threadOrigin?.claim ?? claim?.at) &&
    row.created_at_ms <= (ticket.threadOrigin?.bind ?? bind?.at) &&
    row.name?.startsWith('[AC-' + (ticket.threadRootId ?? ticket.id) + '] ')
  if (row.project_id === null ? !row.inRoot || !createdHere : row.project_id !== row.expected) return
  return {
    projectId: row.expected, archived: !!row.archived, pinned: !!row.is_pinned,
    managed: ticket.createdThread === ticket.thread || !!createdHere,
  }
}

// The final reply is written after the last progress report. Only project the
// verified ticket's latest turn, never a previous answer while a new turn runs.
export function readConclusion(ticket, home = codexHome()) {
  if (!inspectThread(ticket, false, home)?.managed) return
  const last = ticket.events.at(-1)
  // Acceptance and the legacy delivery controls do not request a new answer.
  // The dispatcher can append a block *after* the final answer. Keep the
  // preceding event as the cutoff, including any new user input or return.
  const missing = ticket.status === 'blocked' && flow.isReportBlock(last)
  const since = ticket.events.findLast(e => !(missing && e === last) &&
    !['accept', 'deliver', 'confirm'].includes(e.action))?.at
  if (!Number.isFinite(since)) return
  const until = ticket.status === 'done' ? Math.floor(last.at / 1000) : Number.MAX_SAFE_INTEGER
  // Turn start times are only precise to a second. A handoff may happen
  // within that same second, before the prior turn has written its answer.
  const acceptedTurn = ticket.status === 'done' ? ticket.archive?.turn ?? null : null
  const db = new DatabaseSync(join(home, 'thread_history_1.sqlite'), { readOnly: true })
  try {
    const row = db.prepare(`
      WITH latest AS (
        SELECT thread_id, turn_id, status, completed_at, final_agent_item_id
        FROM thread_turns WHERE thread_id=? AND started_at<=?
          AND (? IS NULL OR turn_id=?)
        ORDER BY rollout_ordinal DESC LIMIT 1
      )
      SELECT i.created_at_ms AS at, json_extract(i.item_json,'$.text') AS text
      FROM latest t JOIN thread_items i USING(thread_id, turn_id)
      WHERE t.status='completed' AND t.completed_at IS NOT NULL
        AND t.turn_id IS NOT ?
        AND i.item_id=t.final_agent_item_id AND i.item_type='agentMessage'
        AND json_extract(i.item_json,'$.phase')='final_answer' AND i.created_at_ms>=?
        AND (? IS NOT NULL OR i.created_at_ms<=?)
    `).get(ticket.thread, until, acceptedTurn, acceptedTurn, ticket.previousTurn ?? null, since,
      acceptedTurn, ticket.status === 'done' ? last.at : Number.MAX_SAFE_INTEGER)
    if (typeof row?.text === 'string' && row.text.trim()) return { at: row.at, text: row.text }
  } finally {
    db.close()
  }
}

// Keep activity separate from ticket history and only read timestamps, never item payloads.
export function readActivity(tickets, home = codexHome()) {
  const activity = {}
  const active = tickets.filter(t => t.status === 'active' && threadIdPattern.test(t.thread))
  if (!active.length) return activity
  let db
  try {
    const verified = withIndex(home, lookup => active.filter(t => {
      const info = lookup(t)
      return info?.managed && !info.archived
    }))
    if (!verified.length) return activity
    db = new DatabaseSync(join(home, 'thread_history_1.sqlite'), { readOnly: true })
    const latest = db.prepare(`
      SELECT turn_id, status, started_at,
        (SELECT max(i.created_at_ms, coalesce(i.completed_at_ms, 0))
         FROM thread_items i WHERE i.thread_id=t.thread_id AND i.turn_id=t.turn_id
         ORDER BY i.updated_at_ordinal DESC LIMIT 1) AS at
      FROM thread_turns t WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1`)
    for (const t of verified) {
      const turn = latest.get(t.thread)
      if (!turn?.started_at || turn.turn_id === t.previousTurn) continue
      if (turn.status === 'inProgress') {
        activity[t.id] = { at: Math.max(turn.started_at * 1000, turn.at || 0) }
      } else if (['completed', 'failed', 'interrupted'].includes(turn.status)) {
        activity[t.id] = { ended: true }
      }
    }
  } catch {
    // Missing or incompatible history leaves the ordinary workflow badge intact.
  } finally {
    db?.close()
  }
  return activity
}

// Enrich panel snapshots only. Keep replies, tool arguments and error text out of the board.
export function flagDeniedReports(tickets, home = codexHome()) {
  const blocked = tickets.filter(t => t.status === 'blocked' && threadIdPattern.test(t.thread) &&
    flow.isReportBlock(t.events.at(-1)) && t.events.length > 1)
  if (!blocked.length) return
  let db
  try {
    const verified = withIndex(home, lookup => blocked.filter(t => lookup(t)?.managed))
    if (!verified.length) return
    db = new DatabaseSync(join(home, 'thread_history_1.sqlite'), { readOnly: true })
    const denied = db.prepare(`
      WITH latest AS (
        SELECT thread_id, turn_id, status, completed_at FROM thread_turns
        WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1
      )
      SELECT 1 FROM latest t JOIN thread_items i USING(thread_id, turn_id)
      WHERE t.status='completed' AND t.completed_at IS NOT NULL AND i.item_type='mcpToolCall'
        AND i.created_at_ms BETWEEN ? AND ?
        AND json_extract(i.item_json,'$.server')='board' AND json_extract(i.item_json,'$.tool')='report'
        AND json_extract(i.item_json,'$.arguments.id')=? AND json_extract(i.item_json,'$.status')='failed'
        AND json_extract(i.item_json,'$.error.message')='user rejected MCP tool call'
      LIMIT 1`)
    for (const t of verified) {
      if (denied.get(t.thread, t.events.at(-2).at, t.events.at(-1).at, t.id)) t.reportDenied = true
    }
  } catch {
    // A missing or busy host index must not prevent the board from opening.
  } finally {
    db?.close()
  }
}

// A separate app-server process cannot tell whether Desktop is still generating.
// Read the shared projection without loading prompts, replies or queued payloads.
export function inspectThread(ticket, details = true, home = codexHome()) {
  if (!threadIdPattern.test(ticket.thread)) return
  const info = withIndex(home, lookup => lookup(ticket))
  if (!info || !details || info.archived) return info
  function one(file, sql, ...args) {
    const db = new DatabaseSync(join(home, file + '.sqlite'), { readOnly: true })
    try { return db.prepare(sql).get(...args) } finally { db.close() }
  }
  const turn = one('thread_history_1', `SELECT turn_id, status, started_at, completed_at
    FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1`, ticket.thread)
  const queued = one('queue_1', 'SELECT 1 FROM queued_items WHERE thread_id=? LIMIT 1', ticket.thread)
  if (!turn?.turn_id || !turn.started_at) return info
  return { ...info, turn: turn.turn_id, started: turn.started_at * 1000, queued: !!queued,
    busy: turn.status === 'inProgress', idle: turn.status === 'completed' && !!turn.completed_at }
}

// Archive bookkeeping is independent of workflow events and their version.
// Each write compares the previous revision, including across MCP processes.
export function archiveManager(db, get, connect, inspect, hasSharedWork, ids = threadIdPattern, host) {
  function read(t, details = true) {
    try { return inspect(t, details) } catch { return undefined }
  }
  function completed(t) {
    // Freeze the final turn for historical conclusions and future idle checks.
    const info = read(t)
    t.archive = { state: info?.archived ? 'archived' : hasSharedWork(t) ? 'shared' : 'kept',
      revision: 1, turn: info?.turn, at: Date.now() }
  }
  function save(t, state) {
    const revision = t.archive?.revision ?? 0
    const archive = { ...t.archive, state, revision: revision + 1, at: Date.now() }
    const result = db.prepare(`UPDATE tickets SET body=json_set(body,'$.archive',json(?))
      WHERE id=? AND json_extract(body,'$.thread')=? AND json_extract(body,'$.status')='done'
      AND COALESCE(json_extract(body,'$.archive.revision'),0)=?`)
      .run(JSON.stringify(archive), t.id, t.thread, revision)
    if (!result.changes) throw Error('对话状态已变化，请刷新核对')
    t.archive = archive
  }
  function refresh(tickets) {
    const done = tickets.filter(t => t.status === 'done' && ids.test(t.thread))
    if (!done.length) return
    if (inspect !== inspectThread) return done.forEach(t => reconcile(t, read(t, false)))
    let states
    try { states = withIndex(codexHome(), lookup => done.map(lookup)) } catch { /* Host unavailable. */ }
    done.forEach((t, i) => reconcile(t, states?.[i]))
  }
  function reconcile(t, info) {
    const state = t.archive?.state
    if (state === 'sending' || state === 'restoring') {
      if (Date.now() - t.archive.at < 60000) return
      // An interrupted write must never be replayed just because the panel reopened.
      save(t, info?.archived ? 'archived' : state === 'restoring' && info ? 'kept' : 'unknown')
      return
    }
    if (info?.archived && state !== 'archived') save(t, 'archived')
    else if (info && !info.archived && state === 'archived') save(t, 'kept')
    else if (state === 'pending' || state === 'waiting') save(t, 'kept')
  }
  async function run(id, operation, revision) {
    const t = get(id)
    const restore = operation === 'restore'
    const state = t.archive?.state
    if (t.status !== 'done' || !ids.test(t.thread)) throw Error('请核对已完成需求的绑定对话')
    if (!restore && hasSharedWork(t)) throw Error('还有任务需要使用这个对话，请等全部验收后再归档')
    if (!['archive','restore'].includes(operation) || revision !== (t.archive?.revision ?? 0) ||
        ['sending','restoring'].includes(state) || restore !== (state === 'archived'))
      throw Error('对话状态已变化，请刷新核对')
    function verify(info) {
      if (restore) {
        if (!info) throw Error('无法核对原对话，请在 Codex 中检查')
        if (info.archived) return true
        save(t, 'kept')
        return false
      }
      if (info?.archived) {
        save(t, 'archived')
        return false
      }
      if (hasSharedWork(t) || info?.busy || info?.queued || info?.pending)
        throw Error('对话仍有任务，请结束后再归档')
      if (!info?.turn || !info.idle) throw Error('无法核对项目或对话状态，已保留原对话')
      return true
    }
    if (host && !restore) {
      try { await host.refreshThread(t) } catch { host.forget(t.thread) }
    }
    const before = read(t, !restore)
    if (!verify(before)) return { id }
    save(t, restore ? 'restoring' : 'sending')
    let session, sent = false
    try {
      if (host?.archive) {
        await host.refreshThread(t)
        const latest = read(t, !restore)
        if (!verify(latest)) return { id }
        if (!restore && latest.turn !== before.turn) throw Error()
        const current = get(id)
        if (current.thread !== t.thread || current.archive?.revision !== t.archive.revision) throw Error()
        sent = true
        await host.archive(t, restore)
        if (read(t, false)?.archived !== !restore) throw Error()
        save(t, restore ? 'kept' : 'archived')
        return { id }
      }
      const connection = await connect(t.project)
      session = connection.session
      if (connection.projectId !== before.projectId) throw Error()
      const last = restore ? null : (await session.request('thread/turns/list', {
        threadId: t.thread, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
      })).data?.[0]
      const info = read(t, !restore)
      if (!verify(info)) return { id }
      if (info.projectId !== connection.projectId || (!restore && (last?.id !== before.turn ||
          last.status !== 'completed' || info.turn !== before.turn))) throw Error()
      const current = get(id)
      if (current.status !== 'done' || current.thread !== t.thread || current.project !== t.project ||
          current.archive?.revision !== t.archive.revision) throw Error()
      sent = true
      await session.request(restore ? 'thread/unarchive' : 'thread/archive', { threadId: t.thread })
      if (read(t, false)?.archived !== !restore) throw Error()
      save(t, restore ? 'kept' : 'archived')
    } catch {
      const actual = read(t, false)
      if (actual?.archived === !restore) save(t, restore ? 'kept' : 'archived')
      else {
        save(t, restore ? 'archived' : sent ? 'unknown' : 'failed')
        throw Error(restore ? '恢复失败，请核对原对话后重试' :
          sent ? '归档回执不明，请核对后再试' : '无法安全归档，已保留原对话')
      }
    } finally {
      session?.close()
    }
    return { id }
  }
  return { completed, refresh, run }
}
