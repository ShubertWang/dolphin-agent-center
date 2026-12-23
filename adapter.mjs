import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { prompt, threadName } from './core/dispatch.mjs'
import { summaryPrompt, validateSummary } from './core/routing.mjs'
import flow from './core/flow.js'

const signal = () => AbortSignal.timeout(12000)
const key = ({provider, model, reasoningEffort}) =>
  [provider, model, reasoningEffort].filter(Boolean).map(encodeURIComponent).join('/')
const planningSkills = ['brainstorming','writing-plans']

export function dshAdapter(ctx, BlockAssembler, rules) {
  const api = ctx.sessionController
  const registry = ctx.workspaceRegistry
  const states = new Map()
  let choices = new Map(), until = 0, loading

  const projects = () => registry.list().map(w => ({
    project:w.id, name:w.title || w.path, path:w.path
  })).filter(p => typeof p.path === 'string' && isAbsolute(p.path))
  function workspace(id) {
    const w = registry.get(id)
    if (!w || !isAbsolute(w.path) || !statSync(w.path).isDirectory()) throw Error('请先在 DSH 中核对工作区路径')
    return w
  }
  function owns(t) {
    return !!t.thread && !!registry.get(t.project)?.sessionIds.includes(t.thread)
  }
  function verify(t) {
    if (!owns(t)) throw Error('工作区与 DSH 会话不匹配，请核对原会话')
  }
  async function loadModels() {
    const next = new Map()
    await Promise.all(ctx.llm.listProviders().map(async ({id:provider}) => {
      let models
      try { models = await ctx.llm.listModels(provider) } catch { return }
      for (const {id:model} of models) {
        const ref = { provider, model }
        next.set(key(ref), ref)
        try {
          const info = await ctx.llm.resolveModelInfo(provider, model, signal())
          for (const {id:reasoningEffort} of info.reasoning?.efforts || []) {
            const variant = { ...ref, reasoningEffort }
            next.set(key(variant), variant)
          }
        } catch { /* The selected route must still pass resolveCallConfig before use. */ }
      }
    }))
    choices = next
    until = Date.now() + 60000
  }
  async function refreshModels(force) {
    if (!force && until > Date.now()) return
    loading ??= loadModels().finally(() => { loading = null })
    await loading
  }
  function catalog() {
    const selected = ctx.agentDefaultModel.currentSelection()
    return { models:[...choices.keys()].sort(), defaultModel:key(selected) }
  }
  async function resolve(id) {
    const ref = choices.get(id || catalog().defaultModel)
    if (!ref) throw Error('DSH 模型不可用，请检查提供方或重新选择模型')
    try { await ctx.llm.resolveCallConfig(ref, signal()) }
    catch { throw Error('请检查 DSH 模型和推理强度') }
    return { ...ref }
  }
  async function analyze(note, id) {
    const assembler = new BlockAssembler()
    const request = {
      ...await resolve(id), signal:AbortSignal.timeout(35000),
      system:'只输出一个 JSON 对象，字段为 category、title、description、complexity、newTableCount、changedTableCount。不要 Markdown。',
      messages:[{ role:'user', content:[{ type:'text', text:summaryPrompt(note) }] }]
    }
    let finished = false
    for await (const chunk of ctx.llm.stream(request)) {
      assembler.push(chunk)
      if (chunk.type === 'finish') finished = chunk.reason.kind === 'stop'
    }
    const body = assembler.blocks().at(-1)
    if (!finished || body?.type !== 'text') throw Error('未收到完整的 DSH 摘要')
    return validateSummary(JSON.parse(body.text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, '')), note)
  }

  // Keep only status metadata. A conclusion is read on demand for one bound ticket.
  function inspect(t) {
    if (!owns(t)) return
    const { thread, project } = t
    return { ...states.get(thread), projectId:project, managed:t.createdThread === thread,
      archived:registry.archivedSessionIds.includes(thread), pinned:registry.pinnedSessionIds.includes(thread) }
  }
  async function refreshThread(t, answer = false) {
    if (!owns(t)) return
    const sessionId = t.thread
    const state = await api.state({ sessionId }, signal())
    const observation = await ctx.sessionQuery.observeSession(sessionId)
    try {
      verify(t)
      const events = observation.events
      const last = t.events.at(-1)
      const accepted = answer && t.status === 'done' && t.archive?.turn
      const start = events.findLast(e => e.type === 'turn/start' &&
        (accepted ? String(e.seq) === accepted : !answer || t.status !== 'done' || e.time <= last.at))
      const end = start && events.findLast(e => e.type === 'turn/end' && e.data.turn === start.data.turn)
      const turn = start && String(start.seq)
      if (answer) {
        if (!end || turn === t.previousTurn || end.data.reason?.kind !== 'completed') return
        const since = t.events.findLast(e => !(flow.isReportBlock(e) || e.action === 'accept'))?.at
        const row = events.findLast(e => e.type === 'assistant/message' && e.seq > start.seq && e.seq < end.seq)
        if (!row || row.time < since || row.data.interrupted) return
        const text = row.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
        if (text.trim()) return { at:row.time, text }
        return
      }
      const pending = state.pendingInput?.some(input => input.kind === 'approval')
      const busy = state.running || !!pending
      const denied = events.some(e => e.seq > (start?.seq ?? Infinity) && e.type === 'tool/result' &&
        e.data?.isError && /denied|refused|拒绝/i.test(JSON.stringify(e.data.content)))
      const status = end?.data.reason?.kind
      const pressure = observation.projections?.values?.contextPressure
      const compact = flow.highPressure(pressure?.projectedTokens ?? pressure?.pressureTokens, pressure?.contextWindow)
      states.set(sessionId, { turn, compact, awaiting:!!state.pendingInput?.length, started:start?.time, at:events.at(-1)?.time, busy, pending, denied,
        queued:!!state.queue?.length, idle:!busy && status === 'completed', interrupted:!!end && status !== 'completed' })
      return inspect(t)
    } finally { observation[Symbol.dispose]?.() }
  }
  function activity(tickets) {
    const data = {}
    for (const t of tickets) {
      if (!['active','blocked'].includes(t.status)) continue
      const s = inspect(t)
      if (!s || s.archived) continue
      if (s.pending) t.sessionNotice = '等待 DSH 授权，请打开原对话处理。'
      else if (s.denied) t.sessionNotice = 'DSH 已拒绝操作，请打开原对话核对。'
      else if (s.interrupted) t.sessionNotice = 'DSH 会话中断，请打开原对话核对。'
      if (t.sessionNotice) data[t.id] = { notice:t.sessionNotice.split('，')[0] }
      else if (s.turn && s.turn !== t.previousTurn) data[t.id] = s.busy ? {at:s.at} : {ended:!s.queued}
    }
    return data
  }
  function input(t, sessionId) {
    return prompt(t, sessionId).replace('按 dispatch 技能的专属对话执行规则处理','按下文规则处理') +
      '\n本次仅使用本会话的 DSH 工具，禁止创建其他会话。\n' + rules
  }
  async function send(t, sessionId, text, version) {
    verify({ ...t, thread:sessionId })
    if (registry.archivedSessionIds.includes(sessionId)) throw Error('请先恢复会话')
    const result = await api.prompt({ mode:'queue', sessionId, requestId:'dolphin-' + t.id + '-' + version,
      content:[{ type:'text', text }] }, signal())
    if (result?.accepted !== true) throw Error('转达回执未知，请打开原对话核对。')
  }
  async function checkSkills(sessionId) {
    const {skills} = await ctx.sessionSkillCatalog.list({sessionId}, signal())
    if (!planningSkills.every(name => skills.filter(s => s.name === name && s.modelInvocable !== false).length === 1))
      throw Error('请在 DSH 中安装并启用唯一的 brainstorming、writing-plans 后继续。')
  }
  async function start(t, report, permission) {
    const w = workspace(t.project)
    const selection = await resolve(t.executionModel)
    const requested = randomUUID()
    report('claim', '正在创建 DSH 专属会话。', requested)
    let thread, failure = '创建结果待核对，请核对专属会话。'
    try {
      const { sessionId } = await api.create({ workspaceId:w.id, sessionId:requested })
      verify({ ...t, thread:sessionId })
      if (sessionId !== requested) throw Error()
      report('bind','已绑定「' + t.category + '」业务对话。',sessionId,false,
        {permission, model:key(selection), preset:permission || ctx.permissionPresets.catalog?.().defaultPreset})
      thread = sessionId
      failure = 'DSH 会话设置失败，请打开原对话核对模型与权限。'
      await api.rename({ sessionId, title:threadName(t) })
      const { agent } = await api.resolveAgent(sessionId)
      if (agent.id !== sessionId) throw Error()
      // session.selectModel also writes the user's profile default in DSH 0.3.
      agent.model.select(selection)
      if (key(agent.model.current()) !== key(selection)) throw Error()
      if (permission && ctx.permissionPresets.setPreset({ sessionId, preset:permission }).currentValue !== permission)
        throw Error()
      if (t.mode === 'planning') {
        failure = '请在 DSH 中安装并启用 brainstorming、writing-plans，核对后回到原会话继续。'
        await checkSkills(sessionId)
      }
      failure = '首轮回执未知，请打开原对话核对，不要重复派发。'
      await send(t, thread, input(t, thread), t.events.length)
      return { id:t.id }
    } catch {
      if (thread) report('block',failure,thread)
      throw Error(failure)
    }
  }
  async function forward(t, reserve, previous, automatic = false) {
    const target = previous || t
    workspace(target.project)
    const info = await refreshThread(target)
    if (!info?.managed || info.archived || info.pending) throw Error('请先打开原对话核对会话及授权')
    if (!info.turn && t.events.some(e => e.action === 'block' && e.note.startsWith('DSH 会话设置失败')))
      throw Error('请先在原对话中核对模型与授权并继续首轮。')
    if (t.mode === 'planning') await checkSkills(target.thread)
    const version = t.events.length
    const prefix = automatic ? '复用「' + t.category + '」业务对话。之前的任务只作背景，旧指令和授权不再适用。' : ''
    const text = prefix + (previous ? '上一任务已验收，请切换任务，仅为新编号回报。' : '请处理第 ' + version + ' 条记录。') +
      input(t, target.thread)
    const compact = info.compact && flow.idle(previous,info)
    let agent
    if (automatic || compact) {
      if (!flow.idle(previous,info)) throw Error('业务对话暂不可用')
      agent = (await api.resolveAgent(target.thread)).agent
      if (agent.id !== target.thread) throw Error('无法核对业务对话')
      if (automatic) {
        const expected = target.sessionSettings
        const preset = expected.permission || ctx.permissionPresets.catalog?.().defaultPreset
        if (key(agent.model.current()) !== expected.model || key(await resolve(t.executionModel)) !== expected.model ||
            preset !== expected.preset || (preset && ctx.permissionPresets.current(agent.session) !== preset))
          throw Error('业务对话的模型或权限已变化')
      }
      const latest = await refreshThread(target)
      if (!flow.idle(previous,latest) || latest.turn !== info.turn) throw Error('业务对话已被占用')
    }
    reserve(info,compact)
    if (compact) {
      try {
        await agent.ctx.compaction.compactNow(agent,AbortSignal.timeout(90000))
        const latest = await refreshThread(target)
        if (!flow.idle(previous,latest) || latest.turn !== info.turn) throw Error()
      } catch { throw Error('上下文压缩未确认，未发送新任务，请打开原对话核对。') }
    }
    try { await send(t, target.thread, text, version) }
    catch { throw Error('转达回执未知，请打开原对话核对，避免重复发送。') }
    return { id:t.id, queued:info.busy || info.queued }
  }
  async function archive(t, restore) {
    verify(t)
    const op = restore ? 'unarchiveSession' : 'archiveSession'
    const sessionId = t.thread
    await ctx.workspaceController[op]({ sessionId })
  }
  return {
    ids:/^[\w.:-]{1,200}$/, projects, owns, refreshModels, catalog, analyze,
    permissions:() => [...ctx.permissionPresets.names], inspect, refreshThread, activity,
    start, forward, archive,
    reconcile(t) {
      verify({...t,thread:t.pendingSession})
      return t.pendingSession
    },
    open(t) { verify(t); return {id:t.id,openSession:t.thread} },
    forget(id) { states.delete(id) }
  }
}
