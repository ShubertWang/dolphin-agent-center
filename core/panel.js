'use strict'
const $ = (id) => document.getElementById(id)
const clientName = document.documentElement.dataset.client || 'Codex'
const demo = document.documentElement.dataset.mode === 'demo'
const escapeText = (value) => String(value).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const { stages, labels } = Flow
const key = 'agent-center-demo-1'
const pending = new Map()
const pendingStarts = new Set()
const pendingForwards = new Map()
const attemptedStarts = new Set()
const pendingSummaries = new Set()
let data = { projects: [], tickets: [] },
  selected,
  dest,
  scope = '',
  tab = 0,
  busy = false,
  seq = 0
// Project IDs are strings and ticket IDs are numbers, as in attachments and lastSent.
const drafts = new Map()
const lastSent = new Map()
const managing = new Set()
function status(text, reply) {
  $(reply ? 'detailNotice' : 'notice').textContent = text
}
const attachments = attachmentUI({
  demo,
  call,
  destination: () => dest,
  current,
  busy: () => busy,
  notify: message,
  status,
})
function fileLinks(event) {
  return (event.files || [])
    .map(
      (f) =>
        '<button class="fileLink" data-file="' +
        escapeText(f.file) +
        '">' +
        escapeText(f.name) +
        '</button>',
    )
    .join('')
}
const colors = [
  'var(--brand)',
  'light-dark(#9670be, #c3a0ed)',
  'light-dark(#4e80b6, #86bdf5)',
  'light-dark(#bb7944, #edac77)',
  'light-dark(#468777, #84d0bb)',
  'light-dark(#486390, #9eaeea)',
]
const icons = [
  'M4 5h16v12H9l-5 4z M8 9h8 M8 13h5',
  'M12 3l10 9-10 9L2 12z M12 3v18',
  'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  'M8 3h8 M10 3v7L4 20h16l-6-10V3 M8 14h8',
  'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6',
]
function seed() {
  const projects = ['访客预约', '影像工作室', document.title, '课程制作', '运营后台', '素材管理'].map(
    (name, i) => ({
      name,
      project: String(i),
    }),
  )
  const tickets = []
  function sample(project, title, stage, note, extra) {
    let t = Flow.create(101 + tickets.length, String(project), title)
    const add = (action, note, questions) => {
      t = Flow.update(t, { action, note, version: t.events.length, thread: 'demo-' + t.id, questions })
    }
    if (stage) {
      add('claim', '正在为需求创建专属对话')
      add('bind', '已建立专属对话，开始梳理需求')
      const notes = [
        '已整理目标和验收标准',
        '方案已整理，进入实现',
        '已提交初版，开始检查',
        '检查通过，请验收',
      ]
      const end = stage === 1 ? 2 : stage
      for (let i = 0; i < end; i++) add('advance', i === end - 1 ? note : notes[i])
      if (extra === 'done') add('accept', '验收通过，任务已完成。')
      if (extra === 'block') add(extra, '新版导出已支持筛选，旧版接口仍有调用。', [
        '是否保留旧版导出接口？建议保留一个版本，方便现有用户迁移。',
        '默认导出当前筛选结果，还是全部预约记录？',
      ])
    }
    t.events.forEach((e, i) => (e.at -= (13 - tickets.length) * 75000 + (t.events.length - i) * 60000))
    tickets.unshift(t)
  }
  sample(0, '优化访客登记页加载速度', 4, '已核对首屏加载结果。', 'done')
  sample(2, '为任务看板增加项目筛选，先出方案', 1, '常用项目直接点选，切换筛选时保留左侧草稿。')
  sample(1, '剪辑城市漫游短片', 4, '画面、音轨和字幕同步检查通过。')
  tickets[0].demoAnswer = '短片已剪好。\n\n开头保留了街头环境声，转场跟着音乐节拍走，字幕已对齐旁白。\n\n请重点看看结尾的停留时间是否合适。'
  sample(0, '增加访客自主取消预约功能', 3, '检查重复取消和权限边界。')
  sample(0, '预约记录导出为 Excel', 2, '开始实现导出接口。', 'block')
  return { projects, tickets, recent: ['0', '1', '2'] }
}

const root = document.documentElement
const themeKey = 'agent-center-appearance'
const themeButtons = $('appearance').querySelectorAll('button')
let themeRevision = 0
let savingTheme = false
function applyTheme(theme) {
  root.dataset.theme = theme
  for (const button of themeButtons)
    button.setAttribute('aria-pressed', String(button.dataset.choice === theme))
}
function hostTheme(theme) {
  if (theme === 'dark' || theme === 'light') root.dataset.host = theme
  else if (theme === 'system') delete root.dataset.host
}

// Codex owns the floating chat. Coordinates are CSS pixels in the panel viewport.
let occlusions = []
let fullscreen = true
function fitHostChat() {
  const rects = occlusions.filter(
    (r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
      r.width > 0 && r.height > 0 && r.x < innerWidth && r.y < innerHeight &&
      r.x + r.width > 0 && r.y + r.height > 0,
  )
  const left = Math.min(innerWidth, ...rects.map((r) => r.x))
  const right = innerWidth - Math.max(0, ...rects.map((r) => r.x + r.width))
  const top = Math.min(innerHeight, ...rects.map((r) => r.y))
  const bottom = innerHeight - top
  const corner = fullscreen && bottom <= 100 && left >= innerWidth - 100
  const tall = bottom > innerHeight * 0.4
  const split = tall && innerWidth > 900 && Math.min(left, right) >= 280
  // A tall floating chat at the edge must not crop the entire viewport.
  const floating = tall && (Math.max(left, right) >= 280 || Math.min(left, right) < 80)
  const messages = $('messages')
  const atEnd = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 3
  root.classList.toggle('chat-split', split)
  root.classList.toggle('chat-above', !floating && !corner && bottom > 0)
  root.style.setProperty('--chat-left', Math.max(0, left - 8) + 'px')
  root.style.setProperty('--chat-right', Math.max(0, right - 8) + 'px')
  root.style.setProperty('--chat-top', Math.max(60, top - 8) + 'px')
  // Some desktop versions omit the minimized button from their reported bounds.
  root.style.setProperty('--corner-space', (corner ? Math.max(44, bottom - 8) : 0) + 'px')
  if (atEnd && !$('conclusion')) messages.scrollTop = messages.scrollHeight
}
function applyHostContext(context) {
  hostTheme(context?.theme)
  // Change notifications are partial. A theme-only update must not reset the layout.
  const rects = context?.['openai/occludingRects']
  if (context?.displayMode || Array.isArray(rects)) {
    if (context?.displayMode) fullscreen = context.displayMode === 'fullscreen'
    if (Array.isArray(rects)) occlusions = rects
    if (!fullscreen) occlusions = []
    fitHostChat()
  }
}
if (!demo) window.addEventListener('resize', fitHostChat)
// The browser tracks the OS when the host supplies no preference.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => hostTheme('system'))
applyTheme(demo ? localStorage.getItem(themeKey) || 'system' : root.dataset.theme)
$('appearance').onclick = async (event) => {
  const theme = event.target.closest('button')?.dataset.choice
  const previous = root.dataset.theme
  if (!theme || theme === previous) return
  savingTheme = true
  applyTheme(theme)
  for (const button of themeButtons) button.disabled = true
  try {
    if (demo) localStorage.setItem(themeKey, theme)
    else await call('set_theme', { theme })
  } catch (err) {
    applyTheme(previous)
    message(err)
  } finally {
    themeRevision++
    savingTheme = false
    for (const button of themeButtons) button.disabled = false
  }
}
window.addEventListener('message', ({ source, data: msg }) => {
  if (demo || source !== parent || msg?.jsonrpc !== '2.0') return
  if (msg.method === 'ui/notifications/host-context-changed') applyHostContext(msg.params)
  if (msg.method) return
  pending.get(msg.id)?.(msg)
})
function rpc(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(Error('未收到 ' + clientName + ' 响应，请刷新核对'))
    }, ['start_ticket', 'forward_ticket'].includes(params?.name) ? 150000 : ['manage_thread','route_ticket'].includes(params?.name) ? 55000 :
      params?.arguments?.action === 'publish' || params?.name === 'summarize_ticket' ? 45000 : 12000)
    pending.set(id, (msg) => {
      pending.delete(id)
      clearTimeout(timer)
      if (msg.error || msg.result?.isError)
        reject(Error(msg.error?.message || msg.result?.content?.[0]?.text || '请求失败'))
      else resolve(msg.result)
    })
    parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*')
  })
}
async function call(name, args = {}) {
  return (await rpc('tools/call', { name, arguments: args })).structuredContent
}
const modelDialog = $('modelDialog')
const modelButton = $('modelSettings')
const modelRoles = ['dispatch', 'normal', 'complex']
const demoModels = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna']
const demoDraftKey = target => key + (typeof target === 'number' ? '-reply-' : '-draft-') + target
function restoreDrafts(snapshot) {
  if (demo) {
    const targets = [...snapshot.projects.map(p => p.project), ...snapshot.tickets.map(t => t.id)]
    for (const target of targets) {
      const saved = localStorage.getItem(demoDraftKey(target))
      if (saved) drafts.set(target, JSON.parse(saved))
    }
  } else {
    for (const draft of snapshot.drafts || []) drafts.set(draft.project, draft)
    for (const draft of snapshot.replyDrafts || []) drafts.set(draft.id, draft)
    delete snapshot.drafts
    delete snapshot.replyDrafts
  }
}
function draftStatus(target) {
  const reply = typeof target === 'number'
  if (target !== (reply ? selected : dest)) return
  const draft = drafts.get(target)
  const el = $(reply ? 'replyDraftStatus' : 'draftStatus')
  el.classList.toggle('failed', !!draft?.failed)
  el.textContent = draft?.failed ? '草稿保存失败，请先复制文字' : ''
}
async function writeDraft(target, draft) {
  const reply = typeof target === 'number'
  const { text, mode, complexity } = draft
  const payload = reply ? { id: target, text } : { project: target, text, mode, complexity }
  if (!reply && draft.predecessorId) {
    payload.predecessorId = draft.predecessorId
    payload.reuseThread = draft.reuseThread !== false
  }
  draft.dirty = false
  draft.lastWrite = Date.now()
  try {
    if (demo) {
      if (text) localStorage.setItem(demoDraftKey(target), JSON.stringify(payload))
      else localStorage.removeItem(demoDraftKey(target))
    } else {
      draft.draftId = (await call(reply ? 'save_reply_draft' : 'save_draft', payload)).draftId
    }
    draft.failed = false
  } catch {
    draft.failed = !draft.dirty
    draft.dirty = true
  }
}
async function flushDraft(target) {
  const draft = drafts.get(target)
  if (!draft) return
  clearTimeout(draft.timer)
  // Serialize writes so a slower save cannot restore old text after a clear or send.
  if (draft.saving) {
    await draft.saving
    if (draft.dirty && !draft.failed) return flushDraft(target)
    return
  }
  if (!draft.dirty) return
  draft.saving = writeDraft(target, draft)
  await draft.saving
  draft.saving = null
  draftStatus(target)
}
function flushAllDrafts() {
  return Promise.all([...drafts.keys()].map(flushDraft))
}
function queueDraft(target, draft, text) {
  const wasEmpty = !draft.text
  draft.text = text
  drafts.set(target, draft)
  if (!text && wasEmpty) return
  draft.dirty = true
  draft.failed = false
  // Write immediately after a pause, then coalesce continuous typing per input.
  clearTimeout(draft.timer)
  const delay = (draft.lastWrite || 0) + 300 - Date.now()
  if (demo || !text || delay <= 0) void flushDraft(target)
  else draft.timer = setTimeout(flushDraft, delay, target)
  draftStatus(target)
}
function editDraft(mode) {
  if (!dest) return
  const draft = drafts.get(dest) || { mode: 'single' }
  const text = $('draft').value
  if (mode) draft.mode = mode
  draft.predecessorId = draft.mode === 'single' ? Number($('predecessor').value) || undefined : undefined
  draft.reuseThread = draft.predecessorId ? $('reuseThread').checked : undefined
  draft.complexity = $('complexity').value
  $('count').textContent = text.length + ' / 4000'
  queueDraft(dest, draft, text)
}
$('draft').oninput = () => editDraft()
$('draft').onblur = () => flushDraft(dest)
$('reply').oninput = () => {
  if (selected) queueDraft(selected, drafts.get(selected) || {}, $('reply').value)
}
$('reply').onblur = () => flushDraft(selected)
window.addEventListener('blur', flushAllDrafts)
window.addEventListener('pagehide', flushAllDrafts)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flushAllDrafts()
})
const draftHint = $('draft').placeholder
const defaultComplexity = $('complexity').value
function renderPredecessor(planning) {
  const id = drafts.get(dest)?.predecessorId
  const select = $('predecessor')
  const candidates = data.tickets.filter(t => t.project === dest && (t.status !== 'done' || t.id === id))
  $('predecessorField').hidden = planning || !candidates.length
  select.replaceChildren(new Option('无，发布后直接调度', ''), ...candidates.map(t =>
    new Option('#' + t.id + ' · ' + (t.status === 'active' ? stages[t.stage] : labels[t.status]) +
      ' · ' + t.title.slice(0, 80), t.id)))
  select.value = id || ''
  $('reuseField').hidden = planning || !id
  $('reuseThread').checked = drafts.get(dest)?.reuseThread !== false
  const waiting = id && candidates.find(t => t.id === id)?.status !== 'done'
  $('send').textContent = planning ? '生成项目计划 ↑' : waiting ? '发布并等待 ↑' : demo ? '发布需求 ↑' : '发布并调度 ↑'
}
$('predecessor').onchange = () => {
  $('reuseThread').checked = true
  editDraft()
  renderPredecessor(false)
}
$('reuseThread').onchange = () => editDraft()
function renderMode(mode) {
  const planning = mode === 'planning'
  for (const button of $('executionMode').children)
    button.setAttribute('aria-pressed', String((button.dataset.modeChoice === 'planning') === planning))
  $('draft').placeholder = planning ? '描述完整项目、目标和限制…\n先生成计划，确认后逐项执行。' : draftHint
  renderPredecessor(planning)
}
$('executionMode').onclick = e => {
  if (busy || !dest || !e.target.dataset.modeChoice) return
  editDraft(e.target.dataset.modeChoice)
  renderMode(e.target.dataset.modeChoice)
}
let modelRevision = 0
if (demo) $('dispatchInfo').textContent = '演示模式只模拟分类，不调用模型生成任务摘要。'
$('complexity').onchange = () => editDraft()
modelButton.onclick = () => {
  const models = demo ? demoModels : data.models || []
  const label = '跟随 ' + clientName + (data.defaultModel ? '（' + data.defaultModel + '）' : '')
  const permission = $('permission')
  const labels = { 'read-only':'只读', 'workspace-write':'工作区读写', 'danger-full-access':'完全访问（免审批）' }
  const presets = data.permissions || []
  permission.replaceChildren(new Option('跟随 ' + clientName, ''), ...presets.map(p => new Option(labels[p] || p, p)))
  if (data.permission && !presets.includes(data.permission)) {
    const removed = new Option(data.permission + '（已不可用）', data.permission)
    removed.disabled = true
    permission.add(removed)
  }
  permission.value = data.permission || ''
  permission.onchange = () => {
    $('permissionInfo').textContent = permission.value === 'danger-full-access'
      ? '完全访问允许读写项目外的文件和访问网络，后台不请求审批。仅用于可信任务。'
      : '新任务只复用权限匹配的对话，已绑定会话保留原权限。需要授权时请打开原对话。'
  }
  permission.onchange()
  let unavailable = false
  for (const role of modelRoles) {
    const select = $(role + 'Model')
    const current = data.modelSettings[role]
    select.replaceChildren(new Option(label, ''), ...models.map((id) => new Option(id, id)))
    if (current && !models.includes(current)) {
      const option = new Option(current + '（不可用）', current)
      option.disabled = true
      select.add(option)
      unavailable = true
    }
    select.value = current
  }
  $('modelError').textContent = !models.length
    ? '未读取到本机模型列表，请刷新看板或选择跟随当前客户端。'
    : unavailable ? '原模型已不可用，请重新选择。' : ''
  modelDialog.showModal()
}
$('cancelModel').onclick = () => modelDialog.close()
modelDialog.oncancel = (e) => {
  if ($('saveModel').disabled) e.preventDefault()
}
$('modelForm').onsubmit = async (e) => {
  e.preventDefault()
  const settings = Object.fromEntries(modelRoles.map((role) => [role, $(role + 'Model').value]))
  const controls = $('modelForm').elements
  for (const el of controls) el.disabled = true
  try {
    if (demo) {
      localStorage.setItem(key, JSON.stringify({ ...data, modelSettings: settings }))
      data.modelSettings = settings
    } else {
      const saved = await call('set_models', { ...settings, permission:$('permission').value })
      data.permission = saved.permission
      data.modelSettings = saved.modelSettings
    }
    modelRevision++
    modelDialog.close()
  } catch (err) {
    $('modelError').textContent = err.message
  } finally {
    for (const el of controls) el.disabled = false
  }
}
function project(id) {
  const active = data.projects.find((p) => p.project === id)
  if (active) return active.name
  const removed = data.removedProjects?.find((p) => p.project === id)
  return removed ? removed.name + '（已移除）' : '未登记项目'
}
function current() {
  return data.tickets.find((t) => t.id === selected)
}
function projectOrder() {
  const projects = new Map(data.projects.map((p) => [p.project, p]))
  // Keep the saved order and fill gaps from the newest tickets.
  const order = new Set([
    ...(data.recent || []),
    ...data.tickets.map((t) => t.project),
    ...projects.keys(),
  ])
  return [...order].map((id) => projects.get(id)).filter(Boolean)
}
function renderPicker(el, value) {
  if (!el.clientWidth) return
  const filter = el.id === 'filter'
  const list = projectOrder()
  if (!filter) $('destinationName').hidden = true
  el.classList.remove('compact-grid')
  if (!list.length) {
    el.textContent = filter ? '全部' : '请在 ' + clientName + ' 中添加项目后刷新看板'
    return
  }
  const button = ({ project, name }) =>
    '<button type="button" data-project="' +
    escapeText(project) +
    '" title="' +
    escapeText(name) +
    '" aria-pressed="' +
    (value === project) +
    '">' +
    escapeText(name) +
    '</button>'
  const option = (p) => '<option value="' + escapeText(p.project) + '">' + escapeText(p.name) + '</option>'
  const all = filter ? button({ project: '', name: '全部' }) : ''
  // Measure the actual labels, including the space needed by the overflow control.
  for (let count = Math.min(5, list.length); count > 0; count--) {
    const shown = list.slice(0, count)
    const rest = list.slice(count)
    const more = rest.length
      ? '<select aria-label="' +
        (filter ? '更多筛选项目' : '更多发布项目') +
        '"><option value="" disabled selected>更多</option>' +
        rest.map(option).join('') +
        '</select>'
      : ''
    el.innerHTML = all + shown.map(button).join('') + more
    // Count actual flex lines, including “更多”. Keep the board toolbar on one line when possible.
    const rows = new Set([...el.children].map((item) => item.offsetTop)).size
    if (filter) {
      if (rows === 1 && [...el.children].every((item) => item.scrollWidth <= item.clientWidth)) break
      if (count === 1) {
        // At very small widths keep the full list and the selected project in a single control.
        el.innerHTML = '<select aria-label="筛选项目"><option value="">全部</option>' +
          list.map(option).join('') +
          '</select>'
        el.firstChild.value = value
      }
      continue
    }
    if (rows <= 2) break
    if (count <= 3) {
      // On narrow screens keep the recent projects available and wrap long names inside the buttons.
      el.classList.add('compact-grid')
      break
    }
  }
  // Highlight an overflow choice in place without displacing a shortcut.
  const more = el.querySelector('select:not(:only-child)')
  if (more && value && !el.querySelector('[aria-pressed="true"]')) {
    more.value = value
    more.title = project(value)
    more.classList.add('selected')
    if (!filter) {
      $('destinationName').textContent = '发布到 ' + more.title
      $('destinationName').hidden = false
    }
  }
}
// Share the board’s 进行中 definition, independent of the active project filter.
const visibleTicket = t => !(t.parentId && t.status === 'waiting')
const inProgress = t => visibleTicket(t) && t.status !== 'done'
const runtime = runtimeView({
  taskProjects: () => new Set(data.tickets.filter(inProgress).map(t => t.project)),
  $, demo, call, esc:escapeText, destination:()=>dest, projects:()=>data.projects,
  diagnose(s) {
    if (busy || !data.projects.some(p=>p.project===s.project)) throw Error('项目不可用或看板正在提交')
    if (drafts.get(s.project)?.text || attachments.list(s.project).length) throw Error('该项目已有草稿，请先处理草稿再发起排查')
    chooseProject($('destination'),s.project)
    view(true)
    $('draft').value = '请排查本项目 '+s.label+'（'+s.service+'）的运行情况，结合运行中心最近的日志和代码分析原因，给出处理建议。'
    editDraft('single')
    renderMode('single')
  },
})
function renderPickers() {
  runtime.strip()
  renderPicker($('destination'), dest)
  renderPicker($('filter'), scope)
}
function chooseProject(el, id) {
  if (id === undefined) return
  if (busy) return renderPickers()
  if (el.id === 'destination') {
    void flushDraft(dest)
    dest = id
    if (demo) localStorage.setItem(key + '-destination', id)
    else call('use_project', { project: id }).catch(message)
    loadDraft()
    $('draft').focus()
  } else {
    scope = id
    if (scope && current()?.project !== scope) closeDetail()
    renderBoard()
  }
  renderPickers()
}
const sizes = new ResizeObserver(renderPickers)
for (const el of [$('destination'), $('filter')]) {
  sizes.observe(el)
  el.onclick = (e) => chooseProject(el, e.target.closest('button')?.dataset.project)
  el.onchange = (e) => chooseProject(el, e.target.value)
}
function starting(t) {
  return t.dispatching || pendingStarts.has(t.id)
}
function dispatching(t) {
  return (starting(t) && ['queued', 'claiming'].includes(t.status)) ||
    (pendingForwards.has(t.id) && pendingForwards.get(t.id) === (t.events?.length ?? t.version))
}
function waiting(t) {
  if (dispatching(t)) return false
  if (t.needsRouting && !starting(t)) return true
  return ['plan', 'review', 'blocked', 'claiming'].includes(t.status)
}
// Older reports mixed questions and progress in a single note. Keep the full note in history.
function legacyQuestions(note) {
  const questions = []
  for (const part of note.split(/(?<=[。！？?])|\n/)) {
    const sentence = part.trim()
    const request = sentence.match(/^请(?:你|您)?确认[：:]?\s*(.+?)[。？?]?$/)
    if (request) {
      const items = request[1].split('、')
      if (items.length > 1 && items.every((item) => item.includes('是否'))) {
        questions.push(...items.map((item) => item.trim() + '？'))
        continue
      }
    }
    if (request || /[？?]$/.test(sentence)) questions.push(sentence)
  }
  return questions
}
function currentBlock(t) {
  if (t.status !== 'blocked') return
  const index = t.events.findLastIndex((e) => e.action === 'block' || e.questions?.length)
  if (index < 0) return
  const event = t.events[index]
  const replied = t.events.slice(index + 1).some((e) => e.action === 'comment' && e.author !== 'agent')
  const missing = Flow.isReportBlock(event)
  const denied = missing && t.reportDenied
  const reason = denied ? Flow.deniedReport : missing ? '本轮对话已结束，看板未收到阶段结果。' : event.note
  return { event, replied, questions: event.questions || legacyQuestions(event.note), reason, missing, denied }
}
function time(at) {
  return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}
let activity = {}
const quietAfter = 10 * 60 * 1000
function renderActivity() {
  let live = 0, quiet = 0
  const now = Date.now()
  for (const el of document.querySelectorAll('.card .signal.active')) {
    const info = activity[el.closest('.card').dataset.id]
    const elapsed = now - info?.at
    const stale = elapsed >= quietAfter
    const running = Number.isFinite(elapsed) && !stale
    el.classList.toggle('live', running)
    el.classList.toggle('quiet', stale || !!info?.ended)
    let label = el.dataset.label
    if (info?.notice) {
      quiet++
      label = info.notice
    } else if (info?.ended) {
      quiet++
      label = '本轮已结束'
    } else if (stale) {
      quiet++
      label = Math.floor(elapsed / 60000) + ' 分钟无活动'
    } else if (running) {
      live++
      const ago = elapsed < 1000 ? '刚刚' : elapsed < 60000 ?
        Math.floor(elapsed / 1000) + ' 秒前' : Math.floor(elapsed / 60000) + ' 分钟前'
      label = (label === '进行中' ? '执行中' : label) + ' · ' + ago
    }
    if (el.textContent !== label) el.textContent = label
  }
  const totals = $('activityTotals')
  totals.hidden = !live && !quiet
  totals.innerHTML = (live ? '<span class="live">后台执行 ' + live + '</span>' : '') +
    (quiet ? '<span class="quiet">需留意 ' + quiet + '</span>' : '')
}
function badge(t) {
  if (dispatching(t)) return '<span class="signal dispatching" role="status">调度中</span>'
  if (t.needsRouting && !starting(t)) return '<span class="signal queued">待调度 →</span>'
  const ahead = Flow.ahead(t, data.tickets)
  const block = currentBlock(t)
  let label = labels[t.status]
  if (ahead) label = '等待 #' + ahead.id + ' 验收'
  else if (t.status === 'waiting' && t.predecessorId) label = '等待 #' + t.predecessorId + ' 验收'
  else if (t.status === 'active' && t.events.findLast(e => e.action !== 'comment')?.action === 'return')
    label = '返工中'
  else if (t.status === 'plan' && t.plan) label = '审阅计划'
  else if (block) {
    if (block.denied) label = '待授权'
    else if (block.replied) label = '已回复'
    else if (block.questions.length) label = '待回答 ' + block.questions.length + ' 项'
  }
  if (t.sessionNotice) label = t.sessionNotice.split('，')[0]
  if (waiting(t)) label += ' →'
  return '<span class="signal ' + (ahead ? 'waiting' : t.status) + '" data-label="' +
    escapeText(label) + '">' + escapeText(label) + '</span>'
}
function planProgress(t) {
  if (t.mode !== 'planning' || t.parentId) return ''
  const count = t.plan?.length
  if (t.completed === undefined)
    return '<div class="planTag">项目规划' + (count ? ' · ' + count + ' 项待确认' : '') + '</div>'
  const bars = t.plan.map((_, i) => '<i class="' + (i < t.completed ? 'passed' :
    i === t.completed ? 'now' : '') + '"></i>').join('')
  return '<div class="planTag">项目规划 · 已验收 ' + t.completed + ' / ' + count +
    '</div><div class="progressTrack" aria-hidden="true">' + bars + '</div>'
}
function stepTitle(item, child) {
  return child?.originalTitle != null ? child.title : item.title
}
function planStep(item, reading = false) {
  const child = data.tickets.find(c => c.id === item.id)
  const state = child ? (child.status === 'active' ? stages[child.stage] : labels[child.status]) : ''
  const title = '<code>' + escapeText(item.code) + '</code><b>' + escapeText(stepTitle(item, child)) + '</b>'
  const dependencies = '前置 · ' + (item.dependsOn.map(escapeText).join('、') || '无')
  if (reading) {
    const link = child ? '<button data-id="' + child.id + '">' + state + ' ↗</button>' : ''
    return '<div class="subtask"><h2 class="stepHead">' + title + link + '</h2>' +
      '<h3>任务目标</h3>' + answerText(item.goal) + '<h3>验收标准</h3>' + answerText(item.acceptance) +
      '<p class="dependencies">' + dependencies + '</p></div>'
  }
  const target = child ? 'data-id="' + child.id + '"' : 'data-subtask="' + escapeText(item.code) + '"'
  return '<button class="planStep" ' + target + '><span class="stepHead">' + title +
    '<small>' + (child ? state + ' ↗' : '查看') + '</small></span>' +
    '<span>' + escapeText(item.goal) + '</span><span>验收 · ' + escapeText(item.acceptance) + '</span>' +
    '<small>' + dependencies + '</small></button>'
}
function planDetail(t) {
  if (t.predecessorId) {
    const previous = data.tickets.find(item => item.id === t.predecessorId)
    if (!previous) return '<p class="hint">找不到前置任务，请刷新看板核对。</p>'
    return '<button class="planLink" data-id="' + t.predecessorId + '">← 前置任务 #' +
      t.predecessorId + ' · ' + escapeText(previous.title.slice(0, 60)) + ' · ' + labels[previous.status] + '</button>' +
      '<p class="hint">' + (t.threadRootId && !t.reusedFromId ? '沿用前置任务的对话和模型' : '不沿用前置任务的对话') + '</p>'
  }
  if (t.parentId)
    return '<button class="planLink" data-id="' + t.parentId + '">← 项目计划 #' + t.parentId +
      '　/　' + escapeText(t.code) + '</button>'
  if (!t.plan) return ''
  const rows = t.plan.map(item => planStep(item)).join('')
  return '<div class="planDetail">' + planProgress(t) +
    answerText(t.design) +
    '<p class="hint">' + (t.status === 'plan' ? '确认后创建独立子任务。按以下顺序执行，每项验收后启动下一项。' :
      '点击任务查看交付记录和专属对话。') + '</p>' + rows + '</div>'
}
function card(t) {
  const name = project(t.project)
  const color = colors[data.projects.findIndex(p => p.project === t.project) % colors.length] || 'currentColor'
  const count = t.events.reduce((n, e) => n + (e.files?.length || 0), 0)
  const hint = [name + ' #' + t.id, t.title, t.parentId && '计划 #' + t.parentId + ' / ' + t.code,
    count && count + ' 个附件', '最近记录 ' + time(t.events.at(-1).at)].filter(Boolean).join('\n')
  return '<button class="card' + (waiting(t) ? ' attention' : '') +
    (t.status === 'blocked' ? ' urgent' : '') + (selected === t.id ? ' active' : '') +
    '" data-id="' + t.id + '" title="' + escapeText(hint) + '"><div class="taskHead">' +
    '<span class="project"><i style="--project:' + color + '"></i><span>' + escapeText(name) +
    '</span></span><code>#' + t.id + '</code>' + badge(t) + '</div>' +
    planProgress(t) + '<strong>' + escapeText(t.title) + '</strong></button>'
}
function renderBoard() {
  runtime.syncBoard()
  const items = data.tickets
    .filter((t) => visibleTicket(t) && (!scope || t.project === scope))
    .sort((a, b) => Number(waiting(b)) - Number(waiting(a)) || b.events.at(-1).at - a.events.at(-1).at)
  const groups = [
    items.filter(inProgress),
    items.filter(waiting),
    items.filter((t) => t.status === 'done'),
  ]
  const statusFilter = $('statusFilter')
  statusFilter.innerHTML = ['进行中', '待处理', '已完成']
    .map((name, i) => '<option value="' + i + '">' + name + ' ' + groups[i].length + '</option>')
    .join('')
  statusFilter.value = String(tab)
  $('board').innerHTML = stages
    .map((s, i) => {
      const col = groups[tab].filter((t) => t.stage === i)
      return (
        '<div class="lane"><h2 style="--ink:' +
        colors[i] +
        '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
        icons[i] +
        '"/></svg>' +
        s +
        '<span>' +
        col.length +
        '</span></h2>' +
        (col.map(card).join('') || '<div class="empty">暂无需求</div>') +
        '</div>'
      )
    })
    .join('')
  renderActivity()
}
const archiveLabels = {
  shared: '已为后续任务保留对话',
  kept: '已保留原对话', archived: '对话已归档', pending: '等待归档',
  waiting: '等待对话结束', sending: '正在归档…', restoring: '正在恢复…',
  pinned: '对话已置顶，已保留', continued: '对话有新消息，已保留',
  unverified: '无法核对对话状态，已保留', unknown: '归档回执不明，请核对',
  failed: '归档失败，已保留原对话',
}
function sharing(t) {
  return data.tickets.some(other => other.id !== t.id && other.status !== 'done' &&
    other.threadRootId === (t.threadRootId ?? t.id))
}
function actionButtons(t) {
  let result = ''
  function button(action, text, primary = false) {
    result +=
      '<button data-action="' +
      action +
      '" class="' +
      (primary ? 'primary' : '') +
      '">' +
      text +
      '</button>'
  }
  if (t.needsRouting) {
    if (starting(t)) return '<span class="archiveStatus">正在生成摘要并选择执行模型…</span>'
    button('dispatch', '重新调度', true)
    button('route-normal', '按普通需求调度')
    button('route-complex', '按复杂需求调度')
    return result
  }
  const ahead = Flow.ahead(t, data.tickets)
  if (ahead) result += '<span class="archiveStatus">等待同一对话中的任务 #' + ahead.id + ' 验收</span>'
  if (!demo && !ahead && t.status === 'queued') button('dispatch', '请求调度', true)
  if (!demo && t.status === 'claiming') button('dispatch', '核对专属对话', true)
  if (demo && !ahead && t.status === 'queued') button('claim', '模拟调度', true)
  if (demo && t.status === 'blocked') button('resume', '模拟解除阻塞', true)
  if (demo && t.status === 'active')
    button('advance', ['整理需求', '提交方案', '完成实现', '测试通过'][t.stage], true)
  if (t.status === 'plan') button('approve', t.plan ? '确认计划并开始执行' : '确认方案', true)
  if (t.status === 'review') {
    result += '<span class="archiveStatus">验收后保留对话，供后续任务复用</span>'
    button('accept', '验收通过', true)
  }
  if (t.stage && !['done','running'].includes(t.status)) button('return', '退回修改')
  if (!demo && t.thread && (!t.description || Flow.shortText(t.description) !== t.description) &&
      !t.events[0].note.startsWith('附件 · '))
    button('summarize', pendingSummaries.has(t.id) ? '正在生成摘要…' : t.description ? '精简摘要' : '生成摘要')
  if (t.thread && t.status === 'done') {
    const state = t.archive?.state
    if (archiveLabels[state]) result += '<span class="archiveStatus" role="status">' + archiveLabels[state] + '</span>'
    if (state === 'archived') {
      button('restore', demo ? '模拟恢复原对话' : '恢复并打开原对话 ↗', true)
      return result
    }
    if (state === 'restoring' || state === 'sending') return result
    if (!sharing(t) && state !== 'pending' && state !== 'waiting')
      button('archive', ['failed', 'unknown'].includes(state) ? '重试归档' : '归档原对话')
  }
  if (t.sessionNotice) result += '<span class="archiveStatus">' + escapeText(t.sessionNotice) + '</span>'
  if (!demo && t.thread) button('open-thread', '打开原对话 <span aria-hidden="true">↗</span>', t.reportDenied)
  return result
}
function modelDescription(t) {
  const model = t.executionModel ?? t.dispatchModel
  if (model === undefined) return ''
  const level = t.complexity ? (t.complexity === 'complex' ? '复杂需求' : '普通需求') : '发布时设置'
  const via = (t.routingModel ? ' · 调度 ' + escapeText(t.routingModel) : '') +
    (t.summaryModel ? ' · 摘要 ' + escapeText(t.summaryModel) : '')
  const business = t.category ? ' · 业务分类 ' + escapeText(t.category) : ''
  const reuse = t.reusedFromId ? ' · 复用任务 #' + t.reusedFromId + ' 的对话' : ''
  return '<br>' + level + business + reuse + via + ' · 执行 ' + escapeText(model || '跟随 ' + clientName)
}
function questionList(questions) {
  return '<ol>' + questions.map((q) => '<li>' + escapeText(q) + '</li>').join('') + '</ol>'
}
function renderQuestions(block) {
  const box = $('questions')
  box.hidden = !block
  if (!block) {
    box.replaceChildren()
    $('reply').removeAttribute('aria-describedby')
    return
  }
  const { questions, replied, reason, denied, missing } = block
  const heading = replied ? '已回复，等待处理'
    : questions.length ? '需要你回答 · ' + questions.length + ' 项'
    : denied ? '阶段回报未获授权' : '当前阻塞原因'
  const message = denied && !replied
    ? '后台无法弹出授权请求。点「打开原对话」，发送“继续处理并重新提交阶段回报”，按提示确认 report 权限。'
    : missing && !replied ? reason + ' 请在原对话中核对执行情况并补交回报。' : reason
  box.innerHTML = '<strong>' + heading + '</strong>' +
    (questions.length ? questionList(questions) : '<p>' + escapeText(message) + '</p>')
  box.scrollTop = 0
  $('reply').setAttribute('aria-describedby', 'questions')
}
function conversation(t, block) {
  const stageName = (index) => index === 5 ? '部署（历史）' : stages[index]
  const who = '<div class="who"><span class="avatar">✧</span>调度中心</div>'
  return (
    '<div class="bubble">' +
    escapeText(t.events[0].note) +
    fileLinks(t.events[0]) +
    '</div>' +
    who +
    '<div class="thread">' +
    escapeText(project(t.project)) +
    ' · ' +
    escapeText(t.thread || '尚未绑定对话') +
    modelDescription(t) +
    '</div>' +
    t.events
      .map((e, i) => {
        const label =
          e.action === 'return'
            ? stageName(t.events[i - 1].stage) + ' → ' + stageName(e.stage) + ' · 退回'
            : stageName(e.stage) + ' · ' + (e.status === 'release' ? '待部署确认' : labels[e.status])
        if (e.action === 'comment' && e.author !== 'agent')
          return '<div class="bubble">' + escapeText(e.note) + fileLinks(e) + '</div>'
        return (
          '<div class="entry"><small>' +
          time(e.at) +
          '　' +
          label +
          '</small>' +
          (i === 0 ? (e.status === 'waiting' ? '已建卡，等待前序任务验收。' : '已发布，等待调度。') : escapeText(e.note)) +
          (e.questions && e !== block?.event ? questionList(e.questions) : '') +
          '</div>'
        )
      })
      .join('')
  )
}
// Escape report text before adding any formatting.
function inline(s) {
  return escapeText(s).replace(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g,
    (_, bold, code) => bold ? '<strong>' + bold + '</strong>' : '<code>' + code + '</code>')
}
function answerText(text) {
  return text.trim().split(/\r?\n\s*\n/).map(part => {
    const lines = part.split(/\r?\n/)
    if (lines.every(line => /^[-*] /.test(line)))
      return '<ul>' + lines.map(line => '<li>' + inline(line.slice(2)) + '</li>').join('') + '</ul>'
    return '<p>' + inline(part) + '</p>'
  }).join('')
}
// Planning drafts are reported with block before the formal advance to plan.
// The final chat reply can be just a summary, so keep the original event numbers.
function proposalVersions(t, confirmed) {
  if (!confirmed && (t?.stage !== 1 || !['blocked', 'plan'].includes(t.status))) return []
  const versions = []
  t.events.forEach((e, index) => {
    if (e.stage !== 1 || e.author === 'user') return
    const submitted = e.action === 'advance' && e.status === 'plan'
    const titled = /^#{1,6}[ \t]/.test(e.note)
    const draft = e.action === 'block' && (titled || /方案|设计稿|设计草案|总体设计/.test(e.note) ||
      e.questions?.some(q => /方案|设计/.test(q)))
    // A follow-up question may mention the design without replacing the document.
    const revision = e.action === 'comment' && e.author === 'agent' && titled
    if (submitted || draft || revision) versions.push(index)
  })
  versions.reverse()
  if (!confirmed) return versions
  // The saved design is the one the user approved, even if other reports follow it.
  const submitted = versions.find(index => t.events[index].action === 'advance' && t.events[index].note === t.design)
  return [submitted ?? 'design', ...versions.filter(index => index !== submitted)]
}
function renderProposal() {
  const t = current()
  const version = $('proposalVersion').value
  const text = version === 'design' ? t.design : t.events[version].note
  const body = $('proposalBody')
  body.innerHTML = text.split(/^(#{1,6}[ \t]+.+)$/m).filter(s => s.trim()).map(part => {
    const heading = part.match(/^(#{1,6})[ \t]+(.+)$/)
    if (!heading) return answerText(part)
    const level = Math.min(heading[1].length + 1, 4)
    return '<h' + level + '>' + inline(heading[2]) + '</h' + level + '>'
  }).join('')
  body.scrollTop = 0
}
// The two readers share the space beside the ticket. Keep their scroll positions
// and selections independent while switching between them.
const readers = [
  { panel: $('proposal'), button: $('showProposal'), name: '方案书' },
  { panel: $('subtasks'), button: $('showSubtasks'), name: '子任务' },
]
let readerOpener
function showReader(panel, opener) {
  for (const reader of readers) {
    const open = reader.panel === panel
    reader.panel.hidden = !open
    reader.button.setAttribute('aria-expanded', String(open))
    reader.button.textContent = (open ? '收起' : '查看') + reader.name
  }
  if (panel) {
    readerOpener = opener
    panel.querySelector('article').focus({ preventScroll: true })
  } else {
    readerOpener?.focus({ preventScroll: true })
    readerOpener = null
    $('proposalBody').replaceChildren()
  }
}
function renderSubtasks(code) {
  const body = $('subtasksBody')
  const plan = current().plan
  $('subtaskPicker').value = code
  body.innerHTML = plan.filter(item => !code || item.code === code).map(item => planStep(item, true)).join('')
  body.scrollTop = 0
}
function syncSubtasks(t) {
  const plan = t?.plan
  const picker = $('subtaskPicker')
  const changed = picker.dataset.ticket !== String(t?.id ?? '')
  $('showSubtasks').hidden = !plan?.length
  if (changed || !plan?.length) {
    if (!$('subtasks').hidden) showReader(null)
    picker.dataset.ticket = String(t?.id ?? '')
    picker.replaceChildren()
    $('subtasksBody').replaceChildren()
  }
  if (!plan?.length) return
  const code = picker.value
  const top = $('subtasksBody').scrollTop
  picker.replaceChildren(new Option('全部 ' + plan.length + ' 项', ''),
    ...plan.map(item => new Option(item.code + ' · ' +
      stepTitle(item, data.tickets.find(t => t.id === item.id)), item.code)))
  if ($('subtasksBody').hasChildNodes()) {
    renderSubtasks(plan.some(item => item.code === code) ? code : '')
    $('subtasksBody').scrollTop = top
  }
}
$('subtaskPicker').onchange = e => renderSubtasks(e.target.value)
for (const { panel, button } of readers) {
  button.onclick = () => {
    if (!panel.hidden) return showReader(null)
    if (panel === $('proposal') && !$('proposalBody').hasChildNodes()) {
      $('proposalVersion').selectedIndex = 0
      renderProposal()
    }
    if (panel === $('subtasks') && !$('subtasksBody').hasChildNodes()) renderSubtasks('')
    showReader(panel, button)
  }
  panel.querySelector('button').onclick = () => showReader(null)
}
function syncProposal(t) {
  const confirmed = Boolean(t?.plan?.length && t.design && ['running', 'done'].includes(t.status))
  const versions = proposalVersions(t, confirmed)
  const picker = $('proposalVersion')
  $('showProposal').hidden = !versions.length
  const source = String(t?.id ?? '') + (confirmed ? ':confirmed' : '')
  const indices = versions.join(',')
  if (picker.dataset.source === source && picker.dataset.indices === indices) return
  if (!$('proposal').hidden && (picker.dataset.source !== source || !versions.length)) showReader(null)
  picker.dataset.source = source
  picker.dataset.indices = indices
  picker.replaceChildren(...versions.map((index, i) => {
    const label = i ? '历史' : confirmed ? '已确认' : '最新'
    return new Option(index === 'design' ? label : label + ' · 第 ' + (index + 1) + ' 条', index)
  }))
  picker.disabled = versions.length < 2
  $('proposalBody').replaceChildren()
  if (!$('proposal').hidden) renderProposal()
}
$('proposalVersion').onchange = renderProposal
function latestUpdate(t, answer) {
  const last = t.events.at(-1)
  if (!answer && Flow.isReportBlock(last)) {
    const previous = t.events.findLast(e => e !== last && !['bind', 'claim'].includes(e.action)) ?? t.events[0]
    const label = previous.action === 'publish' ? '原始需求' : '上次进展'
    return '<div class="row"><strong>' + label + '</strong><time>' + time(previous.at) +
      '</time></div><p>' + escapeText(previous.note) + '</p><p>暂未读取到本轮最终回复。</p>'
  }
  const label = answer ? '原对话结论' : last.action === 'comment' && last.author === 'user'
    ? '你的补充' : '最新进展'
  return '<div class="row"><strong>' + label + '</strong><time>' + time(answer?.at ?? last.at) +
    '</time></div>' + (answer ? answerText(answer.text) : '<p>' + escapeText(last.note) + '</p>')
}
async function refreshConclusion(t) {
  const box = $('conclusion')
  if (!box || demo || box.dataset.loading || (t.status === 'done' && box.dataset.at)) return
  box.dataset.loading = 'true'
  try {
    const { version, answer } = await call('read_conclusion', { id: t.id })
    if (!box.isConnected || current()?.id !== t.id || version !== t.events.length) return
    const stamp = String(answer?.at || '')
    if (stamp !== (box.dataset.at || '')) {
      box.dataset.at = stamp
      box.innerHTML = latestUpdate(t, answer)
    }
  } catch {
    // A temporary host error should leave the current progress or reply readable.
  } finally {
    delete box.dataset.loading
  }
}
let editingTitle
function stopRenaming(focus = false) {
  editingTitle = undefined
  $('renameForm').hidden = true
  $('editTitle').hidden = false
  if (focus) $('editTitle').focus({ preventScroll: true })
}
$('editTitle').onclick = () => {
  const { id, title } = current()
  editingTitle = { id, previousTitle: title }
  $('titleError').textContent = ''
  $('titleInput').value = title
  $('editTitle').hidden = true
  $('renameForm').hidden = false
  $('titleInput').select()
}
$('cancelTitle').onclick = () => stopRenaming(true)
$('renameForm').onkeydown = e => {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault()
    e.stopPropagation()
    if (!$('saveTitle').disabled) stopRenaming(true)
  }
}
$('renameForm').onsubmit = async e => {
  e.preventDefault()
  const edit = editingTitle
  if (!edit || $('saveTitle').disabled) return
  const title = $('titleInput').value.trim()
  if (!title) {
    $('titleError').textContent = '请输入卡片标题'
    return $('titleInput').focus()
  }
  if (title === edit.previousTitle) return stopRenaming(true)
  for (const field of e.target.elements) field.disabled = true
  try {
    if (demo) {
      const snapshot = JSON.parse(localStorage.getItem(key))
      Flow.rename(snapshot.tickets.find(t => t.id === edit.id), edit.previousTitle, title)
      localStorage.setItem(key, JSON.stringify(snapshot))
    } else {
      await call('rename_ticket', { ...edit, title })
    }
    if (editingTitle === edit) stopRenaming(true)
    await refresh().catch(err => message(err, true))
  } catch (err) {
    if (editingTitle === edit) $('titleError').textContent = err.message
  } finally {
    for (const field of e.target.elements) field.disabled = false
  }
}
function renderDetail() {
  const t = current()
  if (editingTitle && editingTitle.id !== t?.id) stopRenaming()
  $('detail').hidden = !t
  syncProposal(t)
  if (!t) return syncSubtasks()
  $('room').textContent = '#' + t.id + ' · ' + stages[t.stage] + ' · ' +
    (dispatching(t) ? '调度中' : labels[t.status])
  $('ticketTitle').textContent = t.title
  const list = $('messageContent')
  const related = id => {
    const ticket = data.tickets.find(c => c.id === id)
    return [ticket?.events.length, ticket?.title]
  }
  const relatedVersions = t.predecessorId ? related(t.predecessorId) : t.plan?.map(item => related(item.id))
  const version = JSON.stringify([t.id, t.events.length, t.reportDenied, t.sessionNotice, t.description,
    t.needsRouting, relatedVersions])
  const block = currentBlock(t)
  $('actions').innerHTML = actionButtons(t)
  if (managing.has(t.id)) for (const b of $('actions').querySelectorAll('button')) b.disabled = true
  const dispatch = $('actions').querySelector('[data-action="dispatch"]')
  if (dispatch) dispatch.disabled = starting(t)
  const summarize = $('actions').querySelector('[data-action="summarize"]')
  if (summarize) summarize.disabled = pendingSummaries.has(t.id)
  $('respond').hidden = !!t.needsRouting || ['done','running','waiting'].includes(t.status)
  $('reply').placeholder = t.plan ? '提出调整意见，重新生成计划…' : '为这条需求补充说明…'
  $('respondButton').classList.toggle('primary', !block?.denied)
  if (block?.denied) $('reply').placeholder = '可补充需求，授权请在原对话中处理…'
  else if (block && !block.replied)
    $('reply').placeholder = block.questions.length > 1 ? '可按编号逐条回复…' : '说明如何继续…'
  $('recipient').textContent = project(t.project) + ' · #' + t.id
  $('respondButton').textContent = demo || !t.thread ? '发送回复 ↑' : '回复并转达 ↑'
  attachments.render(true)
  const draft = drafts.get(t.id)?.text || ''
  draftStatus(t.id)
  if ($('reply').value !== draft) $('reply').value = draft
  if (list.dataset.version !== version) {
    list.dataset.version = version
    syncSubtasks(t)
    renderQuestions(block)
    const history = conversation(t, block)
    const summary = t.description ? '<div class="taskSummary"><p>' + escapeText(t.description) + '</p></div>' : ''
    if (t.thread) {
      const answer = demo && t.demoAnswer && ['review', 'done'].includes(t.status)
        ? { text: t.demoAnswer, at: t.events.at(-1).at } : null
      const conclusion = '<div id="conclusion" aria-live="polite">' + latestUpdate(t, answer) + '</div>'
      list.innerHTML = planDetail(t) + (t.plan ? '' : summary + conclusion) +
        '<details><summary>需求与过程记录</summary>' + (t.plan ? summary + conclusion : '') + history + '</details>'
    } else {
      list.innerHTML = planDetail(t) + summary + history
    }
    $('messages').scrollTop = 0
  }
  if (t.thread) refreshConclusion(t)
}
function loadDraft() {
  const draft = drafts.get(dest)
  renderMode(draft?.mode)
  $('complexity').value = draft?.complexity || defaultComplexity
  attachments.render(false)
  const text = draft?.text || ''
  if ($('draft').value !== text) $('draft').value = text
  $('count').textContent = text.length + ' / 4000'
  draftStatus(dest)
}
function render() {
  renderPickers()
  loadDraft()
  renderBoard()
  renderDetail()
}
function openDetail(id) {
  void flushDraft(selected)
  selected = id
  $('detailNotice').textContent = ''
  document.querySelector('.card.active')?.classList.remove('active')
  document.querySelector('.card[data-id="' + id + '"]')?.classList.add('active')
  renderDetail()
  $('close').focus({ preventScroll: true })
}
function closeDetail() {
  stopRenaming()
  void flushDraft(selected)
  selected = undefined
  $('detail').hidden = true
  syncProposal()
  syncSubtasks()
  $('messageContent').replaceChildren()
  delete $('messageContent').dataset.version
  const card = document.querySelector('.card.active')
  card?.classList.remove('active')
  card?.focus({ preventScroll: true })
}
$('close').onclick = closeDetail
document.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('runtime') || e.isComposing || e.key !== 'Escape' || $('detail').hidden || document.querySelector('dialog[open]')) return
  if (readers.some(reader => !reader.panel.hidden)) showReader(null)
  else closeDetail()
})
function view(chat) {
  document.body.classList.toggle('chat', chat)
  $('talk').classList.toggle('picked', chat)
  $('kanban').classList.toggle('picked', !chat)
}
function reveal() {
  document.querySelector('.card.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
// A snapshot requested before a save must not undo the card just returned by the host.
let boardRevision = 0
function mergeTicket(ticket) {
  boardRevision++
  const index = data.tickets.findIndex(t => t.id === ticket.id)
  if (index < 0) data.tickets.unshift(ticket)
  else if (data.tickets[index].events.length <= ticket.events.length) data.tickets[index] = ticket
}
async function refresh(initial = false) {
  const revisionAtStart = ++boardRevision
  // Ignore stale preferences from a snapshot that overlaps a local change.
  const revision = themeRevision
  const modelAtStart = modelRevision
  const next = demo ? JSON.parse(localStorage.getItem(key)) || seed() :
    await call('snapshot', initial ? { includeDrafts: true, syncProjects: true } : {})
  if (!initial && revisionAtStart !== boardRevision) return
  if (next.projectSyncFailed) {
    status('项目清单同步失败，已保留上次清单。可稍后刷新看板重试。')
    delete next.projectSyncFailed
  }
  if (initial) {
    dest = demo ? localStorage.getItem(key + '-destination') : next.destination
    delete next.destination
    restoreDrafts(next)
  }
  if (demo) {
    next.tickets = next.tickets.map(Flow.normalize)
    next.modelSettings ??= Flow.modelDefaults(demoModels, next.dispatchModel)
  } else {
    if (modelAtStart !== modelRevision) { next.modelSettings = data.modelSettings; next.permission = data.permission }
    if (revision === themeRevision && !savingTheme && next.theme && next.theme !== root.dataset.theme)
      applyTheme(next.theme)
    delete next.theme
  }
  // A heartbeat should not replace the board, move focus or reset lane scroll positions.
  activity = next.activity || {}
  delete next.activity
  // The final reply can arrive without another board event.
  if (JSON.stringify(data) === JSON.stringify(next) && $('board').children.length) {
    renderActivity()
    if (current()?.thread) await refreshConclusion(current())
    return
  }
  data = next
  modelButton.disabled = false
  if (demo) localStorage.setItem(key, JSON.stringify(data))
  const active = new Set(data.projects.map(p => p.project))
  if (!active.has(dest)) dest = projectOrder()[0]?.project
  if (!active.has(scope)) scope = ''
  if (!busy) $('draft').disabled = !dest
  $('send').disabled = !dest || busy
  render()
  // A saved unlock survives a closed panel. Never auto-retry uncertain thread creation.
  if (!demo) for (const ticket of data.tickets) {
    if (!active.has(ticket.project)) continue
    if (ticket.needsRouting || starting(ticket) || ticket.status !== 'queued' || attemptedStarts.has(ticket.id)) continue
    if (!ticket.parentId && !ticket.threadRootId && ticket.events[0].status !== 'waiting') continue
    if (Flow.ahead(ticket, data.tickets)) continue
    attemptedStarts.add(ticket.id)
    void requestDispatch(ticket, 'dispatch')
  }
}
function message(e, reply = !!current()) {
  status(e.message, reply)
  if (!reply && matchMedia('(max-width: 900px)').matches) view(true)
}
function simulate(args) {
  const { action, project, note } = args
  const get = id => data.tickets.find(item => item.id === id)
  let t
  if (action === 'publish') {
    const predecessor = get(args.predecessorId)
    if (args.predecessorId && !predecessor) throw Error('找不到前置任务，请重新选择')
    t = Flow.create((data.tickets[0]?.id ?? 0) + 1, project, note, undefined, args.mode, predecessor, args.reuseThread)
    t.complexity = args.complexity
    if (args.complexity === 'auto') {
      t.routingModel = data.modelSettings.dispatch
      t.complexity = /架构|跨模块|重构/.test(note) ? 'complex' : 'normal'
    }
    if (Flow.isMajorDatabaseChange(note)) t.complexity = 'complex'
    t.executionModel = t.threadRootId ? predecessor.executionModel ?? '' : data.modelSettings[t.complexity]
    data.tickets.unshift(t)
    data.recent = [project, ...(data.recent || []).filter(id => id !== project)]
  } else {
    const original = get(args.id)
    if (original.mode === 'planning' && action === 'advance' && original.stage === 1) {
      args.note = '演示计划 · 按基础能力和业务流程分两步交付。'
      args.plan = [
        { code: 'T01', title: '基础能力', goal: '建立数据模型与权限规则', acceptance: '权限用例通过', dependsOn: [] },
        { code: 'T02', title: '核心流程', goal: '实现业务流程并联调', acceptance: '端到端测试通过', dependsOn: ['T01'] },
      ]
    }
    const candidate = action === 'claim' && !original.threadRootId &&
      Flow.candidates(original,data.tickets,data.permission ?? '',data.defaultModel)[0]
    t = candidate ? Flow.bindReused(original,candidate) :
      action === 'claim' && original.threadRootId ? Flow.bindShared(original, get(original.predecessorId)) :
      Flow.update(original, args, action === 'advance' ? 'agent' : 'user')
    if (t.status === 'running') {
      let id = data.tickets[0].id
      for (const child of Flow.createChildren(t, () => ++id, () => data.modelSettings.complex)) data.tickets.unshift(child)
    }
    if (action === 'accept' && t.parentId) Flow.completeChild(get(t.parentId), t, get)
    if (action !== 'accept') delete t.demoAnswer
    if (t.status === 'done') t.archive = { state: sharing(t) ? 'shared' : 'kept', turn:String(t.id) }
    if (action === 'claim' && !t.threadRootId)
      t = Flow.update(t, {
        action: 'bind',
        version: t.events.length,
        thread: 'demo-' + t.id,
        note: '已创建专属对话，开始梳理需求。',
      })
    if (action === 'claim') {
      t.createdThread = t.thread
      t.sessionSettings = {permission:data.permission ?? '',model:t.executionModel}
    }
    data.tickets[data.tickets.findIndex((x) => x.id === t.id)] = t
    if (action === 'accept') {
      for (const next of data.tickets) {
        if (next.status === 'waiting' && next.predecessorId && get(next.predecessorId).status === 'done')
          Flow.unlock(next, '前置任务 #' + next.predecessorId + ' 已验收，等待调度。')
      }
    }
  }
  if (args.files?.length) t.events.at(-1).files = args.files
  localStorage.setItem(key, JSON.stringify(data))
  return t
}
// Users can step through faster. A stale timer must never advance a different card.
async function simulatePlanning(id) {
  for (const [action, version] of [
    ['claim', 1],
    ['advance', 3],
    ['advance', 4],
  ]) {
    await new Promise((resolve) => setTimeout(resolve, 1800))
    if (busy || data.tickets.find((t) => t.id === id)?.events.length !== version) return
    const t = data.tickets.find((item) => item.id === id)
    simulate({ id, action, version, note: notes[action] || progress[t.stage] })
    render()
  }
}
const notes = {
  claim: '开始调度',
  approve: '已确认方案，进入实现。',
  accept: '验收通过，任务已完成。',
  resume: '已补齐依赖，继续处理。',
}
const progress = [
  '目标已明确，开始设计。',
  '设计方案已整理，按需求逐项核对交付结果。',
  '初版已完成，提交检查。',
  '检查通过，等待验收。',
]
// Keep creation checks local to one ticket. Codex may acknowledge messages out of order.
async function requestDispatch(t, action, complexity) {
  const manual = action === 'dispatch'
  const start = manual || action === 'publish'
  if (manual && !t?.needsRouting && !['queued', 'claiming'].includes(t?.status)) return
  const { id } = t
  let version = t.events?.length ?? t.version
  if (start) {
    if (starting(t)) return
    pendingStarts.add(id)
  } else pendingForwards.set(id, version)
  renderBoard()
  if (current()?.id === id) renderDetail()
  try {
    if (t.needsRouting) {
      const { ticket } = await call('route_ticket', { id, complexity })
      mergeTicket(ticket)
      t = ticket
      version = t.events.length
      render()
    }
    if (start && (t.status === 'waiting' || Flow.ahead(t, data.tickets))) return
    if (start && (t.predecessorId || t.parentId)) attemptedStarts.add(id)
    const args = { id, version }
    if (manual && t.status === 'queued' && !t.threadRootId && t.executionModel &&
        !data.models?.includes(t.executionModel)) {
      const model = data.modelSettings[t.complexity]
      if (model && !data.models.includes(model)) throw Error('请先在模型设置中选择可用模型。')
      if (!confirm('原模型已不可用。改用“' + (model || '跟随 ' + clientName) + '”启动本任务？')) return
      args.replaceModel = model
    }
    const result = await call(start ? 'start_ticket' : 'forward_ticket', args)
    if (result?.queued && current()?.id === id)
      $('detailNotice').append(' 需求 #' + id + ' 已加入原对话队列。')
    if (result?.reconciled && current()?.id === id) status('已绑定，请打开原对话核对执行进度。', true)
  } catch (err) {
    const notice = $(current()?.id === id ? 'detailNotice' : 'notice')
    const saved = start ? '已保存' : `第 ${version} 条记录已保存`
    notice.append(` 需求 #${id} ${saved}。${err.message}`)
  } finally {
    if (start) pendingStarts.delete(id)
    else if (pendingForwards.get(id) === version) pendingForwards.delete(id)
    renderBoard()
    if (current()?.id === id) renderDetail()
    void refresh().catch(message)
  }
}
let retry
async function change(action, note, target, previous) {
  if (busy) return
  const publish = action === 'publish'
  const t = publish ? null : previous || current()
  const args = { action, note: note || notes[action] || progress[t?.stage], target }
  if (data.backgroundDispatch && ['publish', 'comment', 'return'].includes(action)) args.background = true
  if (publish) {
    if (!dest) return message(Error('请先选择项目'))
    args.project = dest
    const draft = drafts.get(dest)
    if (draft?.mode === 'planning') args.mode = 'planning'
    else if (draft?.predecessorId) {
      args.predecessorId = draft.predecessorId
      args.reuseThread = draft.reuseThread !== false
    }
    args.complexity = $('complexity').value
    if (args.complexity === 'auto' && !$('draft').value.trim())
      return message(Error('自动判断需要需求正文，请补充文字或手动选择类型'), false)
  } else Object.assign(args, { id: t.id, version: t.events.length })
  if (action === 'approve' && t.plan) args.note = '已确认计划，逐项执行。每项验收后自动调度下一项。'
  busy = true
  if (publish) {
    $('complexity').disabled = true
    $('predecessor').disabled = true
    $('reuseThread').disabled = true
    $('notice').textContent = ''
  }
  $('detailNotice').textContent = ''
  $('send').disabled = true
  $('draft').disabled = publish
  $('reply').disabled = action === 'comment'
  $('respondButton').disabled = true
  try {
    const targetKey = publish ? args.project : t.id
    if (publish || action === 'comment') {
      await flushDraft(targetKey)
      const draftId = drafts.get(targetKey)?.draftId
      if (draftId) args.draftId = draftId
      const ids = await attachments.submit(targetKey, publish ? args.project : t.project, !publish)
      if (ids.length) args.files = ids
    }
    if (publish) {
      const signature = JSON.stringify([args.project, note, args.files, args.complexity, args.mode,
        args.predecessorId, args.reuseThread])
      if (retry?.signature !== signature)
        retry = { signature, request: crypto.getRandomValues(new Uint32Array(4)).join('-') }
      args.request = retry.request
    }
    const result = demo ? simulate(args) : await call('change', args)
    if (result.ticket) {
      mergeTicket(result.ticket)
      if (publish) data.recent = [args.project, ...(data.recent || []).filter(id => id !== args.project)]
    }
    if (publish || action === 'comment') {
      const sent = drafts.get(targetKey)?.text?.trim()
      if (sent) lastSent.set(targetKey, sent)
      attachments.clear(targetKey)
      drafts.delete(targetKey)
      if (demo) localStorage.removeItem(demoDraftKey(targetKey))
      if (publish) loadDraft()
      else if (selected === targetKey) {
        $('reply').value = ''
        draftStatus(targetKey)
        attachments.render(true)
      }
    }
    if (publish) {
      scope = scope && scope !== dest ? dest : scope
      retry = null
      view(false)
      $('notice').textContent = ''
    }
    if (publish) selected = undefined
    if (result.status === 'done') closeDetail()
    else if (publish || tab !== 1 || !waiting(result)) tab = 0
    const dispatch = publish ? result.ticket?.needsRouting || result.status === 'queued' :
      t?.thread && !['done','running','waiting'].includes(result.status)
    if (!demo && !result.duplicate && dispatch) {
      // Saving the card is sufficient to release the composer, even if the host is busy.
      if (action === 'comment' || action === 'return') {
        closeDetail()
        view(false)
        tab = 0
      }
      void requestDispatch(result.ticket ?? result, action)
    }
    if (!demo && !result.ticket) await refresh()
    render()
    if (publish || (result.ticket && !selected)) {
      document
        .querySelector('.card[data-id="' + result.id + '"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    } else reveal()
    if (demo && publish && result.status === 'queued') simulatePlanning(result.id)
  } catch (e) {
    message(e, !publish && !!current())
  } finally {
    busy = false
    $('complexity').disabled = false
    $('predecessor').disabled = false
    $('reuseThread').disabled = false
    $('send').disabled = !dest
    $('draft').disabled = !dest
    if (publish && !matchMedia('(max-width: 900px)').matches) $('draft').focus({ preventScroll: true })
    $('reply').disabled = false
    $('respondButton').disabled = false
  }
}
$('compose').onsubmit = (e) => {
  e.preventDefault()
  const text = $('draft').value.trim()
  const files = attachments.list(dest)
  if (text || files.length) change('publish', text || '附件 · ' + files[0].file.name)
}
$('respond').onsubmit = (e) => {
  e.preventDefault()
  const text = $('reply').value.trim()
  const files = attachments.list(selected)
  if ((text || files.length) && current()) change('comment', text || '补充附件 · ' + files[0].file.name)
}
composerKeys($('draft'), () => lastSent.get(dest))
composerKeys($('reply'), () => lastSent.get(selected))
$('talk').onclick = () => view(true)
$('kanban').onclick = () => {
  view(false)
  reveal()
}
$('statusFilter').onchange = (e) => {
  closeDetail()
  tab = Number(e.target.value)
  renderBoard()
  document.querySelector('.lane .card')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
async function openThread(button) {
  const { id } = current()
  button.disabled = true
  $('detailNotice').textContent = ''
  try {
    await call('open_thread', { id })
  } catch (err) {
    if (current()?.id === id) message(err, true)
  } finally {
    button.disabled = false
  }
}
async function summarizeTicket() {
  const { id } = current()
  if (pendingSummaries.has(id)) return
  pendingSummaries.add(id)
  status('', true)
  renderDetail()
  try {
    await call('summarize_ticket', { id })
    await refresh()
  } catch (err) {
    if (current()?.id === id) message(err, true)
  } finally {
    pendingSummaries.delete(id)
    if (current()?.id === id) renderDetail()
  }
}
async function manageThread(operation) {
  const t = current()
  if (!t || managing.has(t.id)) return
  managing.add(t.id)
  status('', true)
  renderDetail()
  try {
    if (demo) {
      for (const other of data.tickets.filter(item => item.thread === t.thread))
        other.archive = { ...other.archive, state:operation === 'restore' ? 'kept' : 'archived' }
      localStorage.setItem(key, JSON.stringify(data))
    } else {
      await call('manage_thread', { id: t.id, operation, revision: t.archive?.revision ?? 0 })
    }
  } catch (err) {
    if (current()?.id === t.id) message(err, true)
  } finally {
    managing.delete(t.id)
    if (!demo) await refresh().catch(message)
    if (current()?.id === t.id) renderDetail()
  }
}
let returning
document.querySelector('main').onclick = (e) => {
  if (busy) return
  const button = e.target.closest('button')
  if (!button) return
  if (button.dataset.subtask) {
    renderSubtasks(button.dataset.subtask)
    return showReader($('subtasks'), button)
  }
  if (button.dataset.id) return openDetail(Number(button.dataset.id))
  const action = button.dataset.action
  if (action === 'archive' || action === 'restore') return manageThread(action)
  if (action === 'open-thread') return openThread(button)
  if (action === 'summarize') return summarizeTicket()
  if (action === 'dispatch') return requestDispatch(current(), action)
  if (action === 'route-normal' || action === 'route-complex')
    return requestDispatch(current(), 'dispatch', action.slice(6))
  if (action === 'return') {
    returning = current()
    $('backTo').innerHTML = stages
      .slice(0, returning.stage)
      .map((s, i) => '<option value="' + i + '">' + s + '</option>')
      .join('')
    $('backTo').value = Math.min(2, returning.stage - 1)
    $('reason').value = ''
    $('returnDialog').showModal()
  } else if (action) change(action)
}
$('cancel').onclick = () => $('returnDialog').close()
$('feedback').onsubmit = (e) => {
  e.preventDefault()
  if (!$('reason').value.trim()) return
  $('returnDialog').close()
  change('return', $('reason').value.trim(), Number($('backTo').value), returning)
}
async function init() {
  if (!demo) {
    const { hostContext } = await rpc('ui/initialize', {
      appInfo: { name: document.title, version: '0.6.0' },
      protocolVersion: '2026-01-26',
      appCapabilities: {},
    })
    applyHostContext(hostContext)
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*')
  }
  await refresh(true)
  runtime.init()
}
if (!demo) $('send').textContent = '发布并调度 ↑'
$('mode').textContent = demo ? '交互演示' : clientName + ' 插件'
$('refresh').textContent = demo ? '重置演示' : '刷新'
$('refresh').onclick = async () => {
  if (demo) {
    if (!confirm('清除本页的演示记录并恢复示例？')) return
    localStorage.removeItem(key)
    localStorage.removeItem(key + '-destination')
    for (const target of drafts.keys()) localStorage.removeItem(demoDraftKey(target))
    drafts.clear()
    indexedDB.deleteDatabase('agent-center-demo-files')
    location.reload()
  } else {
    await flushAllDrafts()
    const failed = [...drafts].find(([, draft]) => draft.failed)
    if (!failed) location.reload()
    else {
      const [target] = failed
      const label = typeof target === 'number' ? '#' + target + ' 回复' : project(target)
      message(Error(label + '草稿保存失败，已取消刷新，请先复制文字'))
    }
  }
}
view(false)
init()
  .then(() => {
    if (!demo)
      setInterval(() => {
        if (!busy && !document.hidden) refresh().catch(message)
      }, 6000)
  })
  .catch(message)
