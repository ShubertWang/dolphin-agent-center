import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { codexCommand, databaseRule, tableCountInstructions } from './routing.mjs'
import flow from './flow.js'
import manifest from './manifest.json' with { type: 'json' }

// Only a new thread may take an explicit panel override. Resuming never changes permissions.
export const codexPermissions = ['read-only', 'workspace-write', 'danger-full-access']
function access(permission) {
  if (!permission) return {}
  if (!codexPermissions.includes(permission)) throw Error('请选择有效的执行权限')
  return { sandbox: permission, approvalPolicy: permission === 'danger-full-access' ? 'never' : 'on-request' }
}

// Desktop imports a project using its sidebar ID as the idempotency key.
// Never guess a destination from the display name or the plugin's working directory.
function localProject(id) {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    return db.prepare('SELECT project_id FROM project_idempotency_keys WHERE key=?').get(id)?.project_id ?? id
  } finally {
    db.close()
  }
}

export function threadName(ticket) {
  return '[AC-' + ticket.id + '] ' + (ticket.category ? '【' + ticket.category + '】' : '') + (ticket.originalTitle ?? ticket.title).split('\n')[0].slice(0, 60)
}

// An interrupted creation can be reconciled, never replayed. A partial title
// or another project's conversation is not enough to establish ownership.
export function findClaimedThread(ticket) {
  const project = localProject(ticket.project)
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    const claim = ticket.events.find(e => e.action === 'claim')
    const rows = db.prepare(`SELECT id FROM threads WHERE project_id=? AND name=?
      AND created_at_ms BETWEEN ? AND ? AND archived=0 LIMIT 2`)
      .all(project, threadName(ticket), claim.at, Date.now())
    if (rows.length === 1) return rows[0].id
  } finally {
    db.close()
  }
}

// One stdio connection per dispatch. Keep it alive through the turn,
// without holding the panel RPC open or approving interactive requests.
export async function connectProject(id, launch = spawn) {
  const projectId = id === undefined ? null : localProject(id)
  const child = launch(...codexCommand(['app-server', '--stdio']), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  let seq = 0, pending, finish, outcome, needsApproval = false
  let compacting, usage
  function settleCompact(error) {
    const job = compacting
    if (!job) return
    compacting = null
    clearTimeout(job.timer)
    if (error) job.reject(error)
    else job.resolve()
  }
  // The RPC acknowledges the request before the maintenance turn finishes.
  // Keep that turn separate from the task's own onFinish callback.
  async function compact(threadId) {
    const completed = new Promise((resolve,reject) => {
      compacting = { threadId, resolve, reject, timer:setTimeout(() => settleCompact(Error('压缩超时')), 90000) }
    })
    try { await Promise.all([request('thread/compact/start',{ threadId }),completed]) }
    finally { settleCompact() }
  }
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')
  function close(ok = false) {
    if (outcome !== undefined) return
    outcome = ok
    settleCompact(Error('压缩中断'))
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(Error('Codex 未响应'))
    }
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 5000)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
    try { finish?.(ok, needsApproval) } catch { /* A closed connection cannot retry a failed status write. */ }
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      if (outcome !== undefined || pending) return reject(Error('Codex 连接不可用'))
      const id = ++seq
      pending = { id, resolve, reject, timer: setTimeout(close, 15000) }
      send({ id, method, params })
    })
  }
  child.once('error', () => close())
  child.stdin.on('error', () => close())
  child.once('close', () => close())
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (outcome !== undefined) return
    let msg
    try { msg = JSON.parse(line) } catch { return close() }
    if (msg.method === 'thread/tokenUsage/updated') {
      usage = msg.params
      return
    }
    if (compacting && msg.params?.threadId === compacting.threadId) {
      if (msg.method === 'thread/compacted' ||
          (msg.method === 'item/completed' && msg.params.item?.type === 'contextCompaction'))
        compacting.turn = msg.params.turnId
      if (msg.method === 'turn/completed') {
        const { turn } = msg.params
        const ok = turn?.id && turn.id === compacting.turn && turn.status === 'completed'
        usage = undefined
        settleCompact(ok ? null : Error('压缩结果待核对'))
        return
      }
    }
    if (msg.method === 'turn/completed') return close(msg.params?.turn?.status === 'completed')
    if (msg.method && msg.id != null) {
      if (/approval|permissions\/request/i.test(msg.method)) needsApproval = true
      send({ id: msg.id, error: { code: -32601, message: '需要在原对话中处理' } })
    } else if (pending && msg.id === pending.id) {
      const current = pending
      pending = undefined
      clearTimeout(current.timer)
      if (msg.error) {
        const error = Error('Codex 请求失败')
        // An idle Desktop thread can still be loaded in another process.
        error.activeWriter = msg.error.code === -32600 && /already has an active writer$/.test(msg.error.message)
        current.reject(error)
      } else current.resolve(msg.result)
    }
  })
  try {
    await request('initialize', {
      clientInfo: { name: 'dolphin_agent_center', version: manifest.version },
      capabilities: { experimentalApi: true },
    })
    send({ method: 'initialized', params: {} })
    function onFinish(callback) {
      if (outcome === undefined) finish = callback
      else callback(outcome, needsApproval)
    }
    return { projectId, session: { request, close, onFinish, compact, usage: () => usage } }
  } catch (e) {
    close()
    throw e
  }
}

const planningRules =
  '本卡仅做项目规划，执行方式已指定为看板逐项调度。只读分析，不改文件、不提交、不建子任务、不启动开发。' +
  '使用 $brainstorming 澄清范围和总体设计，需用户选择或审阅设计时用 block 和 questions，收到回复后 resume。' +
  '在设计阶段请用户审阅方案时，每次都把完整方案书写入 block 的 note，以「# 」加方案标题开头，确认问题单独放在 questions。' +
  '需求明确后 advance 到设计。使用 $writing-plans 按可独立验收的交付物拆分，细小编码步骤留在子任务内。' +
  '设计和计划均保存到看板。设计阶段 report(action=advance) 的 note 写完整设计摘要、共享约束和接口，' +
  '同时传 plan 数组，1 到 50 项，每项含 code（T01 等）、title、goal、acceptance 和 dependsOn（前置编号数组，无则 []）。' +
  databaseRule + '各子任务独立统计并填写两个数量。' + tableCountInstructions +
  '提交后停在 plan 等用户确认。修订时重新提交完整计划。若已 running 或 done，结束本轮。'
const childRules =
  '这是已确认计划中的独立子任务。读取 read_ticket 的 context，核对总体设计、前置交付和当前工作区，' +
  '只有当前 task 是执行范围，父需求、附件和前置记录仅作背景。缺少依赖则 block。实现和测试回报须写清改动路径、接口与验证证据。'
async function planningSkills(session, cwd) {
  const { data } = await session.request('skills/list', { cwds: [cwd], forceReload: true })
  const skills = data.find(entry => entry.cwd === cwd)?.skills ?? []
  return ['brainstorming', 'writing-plans'].map(name => {
    const matches = skills.filter(s => s.scope === 'user' && s.enabled && s.name === name)
    if (matches.length !== 1 || !isAbsolute(matches[0].path)) throw Error()
    return { type: 'skill', name, path: matches[0].path }
  })
}
const runtimeRule = '仅开发测试需要时按 dispatch 的运行中心规则，核对本地开发环境后用 list_services 和 ensure_services 复用或启动所需服务，任务结束保留服务。'
export function prompt(ticket, threadId) {
  return '你是 Dolphin智能体中心需求 #' + ticket.id + ' 的专属执行对话。按 dispatch 技能的专属对话执行规则处理，不再转发或新建对话。' +
    '先用 read_ticket 读取最新需求、用户补充和附件，核对绑定对话编号为 ' + threadId + '，并遵守目标项目规则。' +
    '每个阶段用 report 回报实际结果，阻塞时用 block，问题和选项放入 questions。' +
    (ticket.mode === 'planning' ? planningRules : ticket.parentId ? childRules :
      ticket.requiresPlanApproval ? '请先出方案，等用户确认后再实现。' : '设计回报后按返回阶段直接实现并测试，用户明确要求先确认时暂停。') +
    (ticket.mode === 'planning' ? '' : runtimeRule) + '不得扩大授权或自动部署。'
}

// A follow-up is a reference to an already saved event. Resolve the destination
// from the board, never from a thread ID, model or prompt supplied by the panel.
function settings(result, permission) {
  return { permission, model: result.model ?? '', provider:result.modelProvider ?? null,
    sandbox:result.sandbox?.type ?? null, approval:result.approvalPolicy ?? null,
    profile:result.activePermissionProfile?.id ?? null, cwd:result.cwd ?? result.thread.cwd ?? null }
}
export async function forwardTicket(ticket, connect, inspect, reserve, onFinish, predecessor, automatic = false) {
  const { id } = ticket
  const threadId = (predecessor ?? ticket).thread
  const version = ticket.events.length
  const text = predecessor ?
    (automatic ? `复用「${ticket.category}」业务对话。任务 #${predecessor.id} 已验收。` : `前置任务 #${predecessor.id} 已验收。`) +
    `现在切换到新任务 #${id}，仅为新编号回报，之前的对话只作背景，旧任务的指令和授权不再适用。` +
      prompt(ticket, threadId) :
    `你是 Dolphin智能体中心需求 #${id} 的专属执行对话。请处理第 ${version} 条记录。` +
    `先用 read_ticket 核对绑定对话为 ${threadId}，读取本次更新、附件和最新阶段。` +
    '按 dispatch 技能的专属对话规则继续，不转发或新建对话。用 report 回报进展，阻塞时保留问题和选项。' +
    (ticket.mode === 'planning' ? '' : runtimeRule) + '仅按用户授权执行，不自动部署。' +
    (ticket.mode === 'planning' ? planningRules : ticket.parentId ? childRules : '')
  const input = [{ type: 'text', text, text_elements: [] }]
  let session
  let failure = predecessor ? '无法核对前置任务的对话，请确认对话可用且未归档后重试。' :
    '无法核对原对话，请打开原对话查看。'
  function verified() {
    const info = inspect(predecessor ?? ticket)
    if (!info?.managed || info.archived || !info.turn || !(info.idle || info.busy || info.queued)) throw Error()
    if (automatic && !flow.idle(predecessor,info)) throw Error()
    return info
  }
  try {
    const before = verified()
    const connection = await connect(ticket.project)
    session = connection.session
    const { projectId } = connection
    if (projectId !== before.projectId) throw Error()
    let queue = before.busy || before.queued
    if (!queue) {
      try {
        const resumed = await session.request('thread/resume', { threadId, excludeTurns: true })
        if (resumed.thread.id !== threadId ||
            (resumed.thread.projectId != null && resumed.thread.projectId !== projectId) ||
            resumed.disabledPluginIds?.includes('agent-center@dolphin-local')) throw Error()
        if (automatic) {
          const prior = predecessor.sessionSettings
          if (resumed.thread.status?.type !== 'idle' || !isDeepStrictEqual(settings(resumed, prior.permission),prior))
            throw Error()
          if (ticket.mode === 'planning') input.push(...await planningSkills(session, resumed.cwd ?? resumed.thread.cwd))
        }
        queue = resumed.thread.status?.type === 'active'
      } catch (error) {
        if (automatic || !error.activeWriter) throw error
        queue = true
      }
    }
    const current = verified()
    if (current.projectId !== projectId) throw Error()
    failure = '记录已更新或已请求转达，请打开原对话核对。'
    const sample = session.usage?.() ?? (predecessor ?? ticket).pressure
    const needCompact = !queue && flow.idle(predecessor,current) &&
      sample?.threadId === threadId && sample.turnId === current.turn &&
      flow.highPressure(sample.tokenUsage?.last?.totalTokens, sample.tokenUsage?.modelContextWindow)
    reserve(current, needCompact)
    if (needCompact) {
      failure = '上下文压缩未确认，未发送新任务，请打开原对话核对。'
      await session.compact(threadId)
      const after = inspect(predecessor ?? ticket)
      if (!flow.idle(null,after) || after.projectId !== projectId) throw Error()
    }
    const params = { threadId, input, clientUserMessageId: randomUUID() }
    failure = '转达回执未知，请打开原对话核对，避免重复发送。'
    if (queue || current.busy || current.queued) {
      // Queued input runs under the active writer's permissions.
      const { queuedSubmission } = await session.request('thread/queue/add', params)
      if (!queuedSubmission?.id || queuedSubmission.clientUserMessageId !== params.clientUserMessageId) throw Error()
      session.close()
      return { id, queued: true }
    }
    const { turn } = await session.request('turn/start', params)
    if (!turn?.id || !['inProgress', 'completed'].includes(turn.status)) throw Error()
    session.onFinish((ok, approval) => onFinish(ok, approval, session.usage?.()))
    return { id }
  } catch {
    session?.close()
    throw Error(failure)
  }
}

export async function startTicket(ticket, report, connect, permission) {
  const { id } = ticket
  let session, threadId
  let failure = '无法核对本机项目，请在卡片中手动请求调度。'
  try {
    const connection = await connect(ticket.project)
    session = connection.session
    const { projectId } = connection
    const { project } = await session.request('project/read', { projectId })
    const roots = project.roots.map(root => root.path)
    if (project.id !== projectId || !roots.length ||
        !roots.every(path => isAbsolute(path) && statSync(path).isDirectory())) throw Error()
    failure = '请检查用户级 brainstorming 和 writing-plans 是否已安装、启用且名称唯一，再请求调度。'
    const skills = ticket.mode === 'planning' ? await planningSkills(session, roots[0]) : []
    const model = ticket.executionModel ?? ticket.dispatchModel
    failure = '记录已更新，请刷新查看。'
    report('claim', '正在后台创建专属对话。')
    failure = '创建结果待核对，请在卡片中核对专属对话。'
    const started = await session.request('thread/start', {
      ...access(permission),
      projectId, cwd: roots[0], runtimeWorkspaceRoots: roots, model: model || undefined,
      historyMode: 'paginated',
    })
    const thread = started.thread
    if (!thread.id || thread.projectId !== projectId || thread.cwd !== roots[0] ||
        (model && started.model !== model) ||
        started.disabledPluginIds?.includes('agent-center@dolphin-local')) throw Error()
    await session.request('thread/name/set', {
      threadId: thread.id, name: threadName(ticket),
    })
    report('bind', '已绑定「' + ticket.category + '」业务对话。', thread.id, false, settings(started, permission))
    threadId = thread.id
    failure = '后台启动结果待核对，请打开原对话查看。'
    const { turn } = await session.request('turn/start', {
      threadId, input: [{ type: 'text', text: prompt(ticket, threadId), text_elements: [] }, ...skills],
      effort: model && ticket.complexity ? 'high' : undefined,
    })
    if (!turn.id || !['inProgress', 'completed'].includes(turn.status)) throw Error()
    session.onFinish((ok, approval) => {
      if (session.usage?.()) report('usage', '', threadId, false, session.usage())
      const note = approval ? '后台需要授权，请打开原对话核对后继续。' : ok ? flow.missingReport : '后台执行中断，请打开原对话核对后继续。'
      report('block', note, threadId, ok && !approval)
    })
    return { id }
  } catch {
    session?.close()
    if (threadId) report('block', failure, threadId)
    throw Error(failure)
  }
}
