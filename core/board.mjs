import { execFile } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { openCommand } from './platform.mjs'
import { runtimeTools, runtimeCall, isRuntime, withServiceLabels } from './runtime.mjs'
import flow from './flow.js'
import { codexPermissions, connectProject, findClaimedThread, forwardTicket, startTicket } from './dispatch.mjs'
import { archiveManager, flagDeniedReports, inspectThread, readActivity, readConclusion, threadIdPattern } from './archive.mjs'
import { analyze, databaseRule } from './routing.mjs'
import { fileTools, fileStore } from './files.mjs'
import { desktopProjects, saveProjectChoices } from './projects.mjs'
import manifest from './manifest.json' with { type: 'json' }

export { saveProjectChoices }
const boardFile = join(homedir(), '.agent-center', 'board.sqlite')
export const resource = {
  uri: 'ui://agent-center/board.html',
  name: manifest.interface.displayName,
  mimeType: 'text/html;profile=mcp-app',
}
const string = { type: 'string' }
const number = { type: 'integer', minimum: 1 }
function tool(name, description, properties, required, meta, title) {
  return {
    name,
    title,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      title,
      readOnlyHint: ['list_services', 'get_service_logs', 'open_board', 'snapshot', 'read_ticket', 'read_conclusion', 'file_read', 'list_tickets'].includes(
        name,
      ),
    },
    _meta: meta,
  }
}
const appOnly = { ui: { visibility: ['app'] } }
const edit = {
  id: number,
  version: number,
  note: string,
  target: { type: 'integer', minimum: 0, maximum: 3 },
}
const themes = ['system', 'light', 'dark']
const complexity = {
  type: 'string', enum: ['normal', 'complex', 'auto'],
  description: databaseRule + '复杂需求选 complex，明确要求自动判断时选 auto，其他需求默认 normal。',
}
const roles = { dispatch: '调度', normal: '普通需求执行', complex: '复杂需求执行' }
const mode = { type: 'string', enum: ['single', 'planning'], description: '明确要求项目规划才使用 planning。' }
const predecessorId = { ...number, description: '单任务可选。同项目已有任务的编号，验收通过后才调度。' }
const reuseThread = { type: 'boolean', description: '指定前置任务时默认沿用其对话，明确要求独立对话时传 false。' }
const plan = {
  type: 'array', minItems: 1, maxItems: 50,
  description: '仅项目规划的设计阶段 advance 必填。code 如 T01，dependsOn 为前置编号，独立任务填 []。',
  items: {
    type: 'object', additionalProperties: false,
    required: ['code', 'title', 'goal', 'acceptance', 'dependsOn'],
    properties: {
      code: { ...string, pattern: '^[A-Za-z][A-Za-z0-9_-]{0,23}$' },
      title: { ...string, maxLength: 120 }, goal: { ...string, maxLength: 1600 },
      acceptance: { ...string, maxLength: 1200 }, dependsOn: { type: 'array', items: string },
      newTableCount: { type: 'integer', minimum: 0, description: '本子任务新增的数据表数。与 changedTableCount 一起填写。' },
      changedTableCount: { type: 'integer', minimum: 0, description: '本子任务修改结构的已有数据表数，按表去重，与新增表数分别统计。' },
    },
  },
}
export const tools = [
  ...fileTools(tool, appOnly),
  ...runtimeTools(tool, appOnly),
  tool(
    'open_board',
    `打开 ${resource.name} 的任务看板和运行中心。`,
    {},
    [],
    {
      ui: { resourceUri: resource.uri },
      'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] },
    },
    resource.name,
  ),
  tool(
    'register_project',
    '登记用户选择的本机 Codex 项目，使用真实项目 ID 和名称。',
    { project: string, name: string },
    ['project', 'name'],
  ),
  tool(
    'list_tickets',
    '在对话中按项目列出最近的 50 条需求摘要，可用项目 ID 筛选。',
    { project: string },
    [],
  ),
  tool(
    'submit_ticket',
    '仅当用户明确要求发布新需求时从 Codex 原生对话建卡。note 保留用户对是否先出方案的原话。重复调用须复用 request。',
    { project: string, note: string, request: string, complexity, mode, predecessorId, reuseThread, dispatch: { type:'boolean', description:'用户明确要求调度时设为 true，优先复用空闲业务对话。' } },
    ['project', 'note', 'request'],
  ),
  tool('read_ticket', '按编号读取需求和历史。events[0].note 为原始需求，title 和 description 仅供跟踪，version 为事件数。', { id: number }, ['id']),
  tool(
    'report',
    '回报实际执行进展。claim 在建对话前调用一次，bind 绑定真实对话。advance 须提供本阶段成果。设计提交后按返回值执行，stage=2 且 active 就继续实现，plan 才等待方案确认。return 需原因和目标栏序号（从 0 起）。',
    {
      ...edit,
      thread: string,
      plan,
      questions: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 4000 },
        minItems: 1,
        maxItems: 20,
        description: 'block 需要用户回答时逐条填写完整问题。每项首句用 25 字以内问清核心问题，选项或建议另起一行。背景写在 note。阻塞中用 comment 追问时，传入当前仍需回答的全部问题。',
      },
      planApprovalQuote: {
        type: 'string',
        description: '仅设计阶段 advance 时，用户明确要求先出方案或确认后再实施且尚未标记时，引用其原话。普通任务省略。',
      },
      action: {
        enum: ['claim', 'bind', 'advance', 'block', 'resume', 'return', 'comment'],
        type: 'string',
      },
    },
    ['id', 'version', 'action', 'note'],
  ),
  tool('use_project', '保存调度对话选中的项目，不改变项目排序', { project: string }, ['project'], appOnly),
  tool('set_theme', '保存面板外观', { theme: { type: 'string', enum: themes } }, ['theme'], appOnly),
  tool(
    'set_models',
    '保存任务摘要与自动判断复杂度、普通需求执行和复杂需求执行的模型。空字符串表示跟随 Codex。',
    { dispatch: string, normal: string, complex: string, permission: string },
    Object.keys(roles),
    appOnly,
  ),
  tool('snapshot', '刷新面板', { includeDrafts: { type: 'boolean' }, syncProjects: { type: 'boolean' } }, [], appOnly),
  tool('save_draft', '保存当前项目的调度草稿，清空正文时删除', {
    project: string, text: { ...string, maxLength: 4000 }, mode, complexity, predecessorId, reuseThread,
  }, ['project', 'text', 'mode', 'complexity'], appOnly),
  tool('save_reply_draft', '按需求编号保存未发送的回复，清空时删除', {
    id: number, text: { ...string, maxLength: 4000 },
  }, ['id', 'text'], appOnly),
  tool('summarize_ticket', '根据已绑定任务的原始需求补充名称，生成或精简为 25 字以内的一句话描述', { id: number }, ['id'], appOnly),
  tool('rename_ticket', '修改看板上的任务标题', {
    id: number, previousTitle: string, title: { ...string, minLength: 1, maxLength: 60 },
  }, ['id', 'previousTitle', 'title'], appOnly),
  tool('read_conclusion', '查看当前需求的原对话结论', { id: number }, ['id'], appOnly),
  tool('route_ticket', '为面板已保存的任务生成摘要并确定执行模型', { id: number, complexity }, ['id'], appOnly),
  tool('start_ticket', '后台调度或核对待绑定的需求', { id: number, version: number, replaceModel: string }, ['id', 'version'], appOnly),
  tool('forward_ticket', '在已绑定的专属对话中处理本次更新', { id: number, version: number }, ['id', 'version'], appOnly),
  tool('open_thread', '在 Codex 中打开需求绑定的原对话', { id: number }, ['id'], appOnly),
  tool('manage_thread', '归档或恢复并打开已完成需求的原对话', {
    id: number, operation: { type: 'string', enum: ['archive', 'restore'] },
    revision: { type: 'integer', minimum: 0 },
  }, ['id', 'operation', 'revision'], appOnly),
  tool(
    'change',
    '保存用户在面板上的操作',
    {
      ...edit,
      project: string,
      request: string,
      draftId: number,
      background: { type: 'boolean', description: '先返回已保存的卡片，面板随后请求调度。' },
      predecessorId,
      reuseThread,
      complexity,
      mode,
      files: { type: 'array', items: string, maxItems: 20 },
      action: {
        enum: ['publish', 'approve', 'return', 'accept', 'comment'],
        type: 'string',
      },
    },
    ['note', 'action'],
    appOnly,
  ),
]
function html(theme) {
  const read = (name, encoding = 'utf8') => readFileSync(new URL(name, import.meta.url), encoding)
  return read('panel.html')
    .replace('data-theme="system"', `data-theme="${theme}"`)
    .replace('data-mode="demo"', 'data-mode="plugin"')
    .replace('src="assets/dolphin.png"', () => `src="data:image/png;base64,${read(manifest.interface.logo, 'base64')}"`)
    .replace(/<script src="([\w.]+)"><\/script>/g, (_, file) => '<script>' + read(file) + '</script>')
    .replace(
      /<link rel="stylesheet" href="([\w.]+)">/g,
      (_, file) => '<style>' + read(file) + '</style>',
    )
}

// Only return visible model IDs and the top-level default. Never send raw config to the panel.
export function localModels(home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const valid = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(id)
  let defaultModel = ''
  let models = []
  try {
    const config = readFileSync(join(home, 'config.toml'), 'utf8').split(/^\s*\[/m, 1)[0]
    const id = config.match(/^\s*model\s*=\s*["']([^"'\n]+)["']\s*(?:#.*)?$/m)?.[1]
    if (valid(id)) defaultModel = id
  } catch { /* The host may manage its own default. */ }
  try {
    const cache = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8'))
    models = cache.models.filter((m) => m?.visibility === 'list' && valid(m.slug)).map((m) => m.slug)
  } catch { /* Keep the board accessible while the model catalog is unavailable. */ }
  return { defaultModel, models }
}

export function createHandler(
  file,
  root = file === ':memory:' ? null : join(dirname(file), 'attachments'),
  modelCatalog = localModels,
  analyzeRequest = analyze,
  run = promisify(execFile),
  connect = connectProject,
  inspect = file === ':memory:' ? () => undefined : inspectThread,
  conclusion = file === ':memory:' ? () => undefined : readConclusion,
  projectSource = file === boardFile ? desktopProjects : null,
  runtime = file === boardFile ? runtimeCall : null,
  host = null,
) {
  const ids = host?.ids ?? threadIdPattern
  const permissions = () => host ? host.permissions() : codexPermissions
  const permission = () => db.prepare("SELECT value FROM panel_preferences WHERE name='permission'").get()?.value ?? ''
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS panel_preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_choices (project TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (project TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS removed_projects (project TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recent_projects (seq INTEGER PRIMARY KEY, project TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS panel_drafts (
      draftId INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT UNIQUE NOT NULL,
      text TEXT NOT NULL, mode TEXT NOT NULL, complexity TEXT NOT NULL, predecessorId INTEGER, reuseThread INTEGER);
    CREATE TABLE IF NOT EXISTS reply_drafts (
      draftId INTEGER PRIMARY KEY AUTOINCREMENT, id INTEGER UNIQUE NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY, request TEXT UNIQUE, thread TEXT UNIQUE, body TEXT);`)
  transaction(() => {
    const columns = db.prepare('PRAGMA table_info(panel_drafts)').all().map(column => column.name)
    for (const field of ['predecessorId', 'reuseThread'])
      if (!columns.includes(field)) db.exec('ALTER TABLE panel_drafts ADD COLUMN ' + field + ' INTEGER')
  })
  const runService = runtime && withServiceLabels(db, runtime)
  const files = fileStore(db, root, checkProject)
  const archives = archiveManager(db, get, connect, inspect, hasSharedWork, ids, host)
  function getTheme() {
    const theme = db.prepare("SELECT value FROM panel_preferences WHERE name='theme'").get()?.value
    return themes.includes(theme) ? theme : 'system'
  }
  function modelSettings(models) {
    const preference = db.prepare('SELECT value FROM panel_preferences WHERE name=?')
    const saved = preference.get('models')?.value
    // Through 0.2.10 dispatch_model selected the execution thread.
    if (saved) return JSON.parse(saved)
    const previous = preference.get('dispatch_model')?.value
    return previous ? flow.modelDefaults(models, previous) : { dispatch: '', normal: '', complex: '' }
  }
  function checkModel(role, model, models) {
    if (model !== '' && !models.includes(model))
      throw Error(roles[role] + '模型不可用，请在看板顶部重新选择模型或切换为跟随 Codex')
  }
  function rememberPublication(project) {
    db.prepare(
      'INSERT OR IGNORE INTO projects SELECT project,name FROM project_choices WHERE project=?',
    ).run(project)
    if (!db.prepare('SELECT 1 FROM projects WHERE project=?').get(project))
      throw Error('请选择已登记的项目')
    db.prepare('INSERT OR REPLACE INTO recent_projects (project) VALUES (?)').run(project)
  }
  function checkProject(project) {
    const registered = db.prepare(
      'SELECT 1 FROM projects WHERE project=? UNION SELECT 1 FROM project_choices WHERE project=?',
    ).get(project, project)
    if (!registered) throw Error('请选择已登记的项目')
  }
  const parseTicket = (row) => flow.normalize(JSON.parse(row.body))
  function projectList() {
    const rows = db.prepare(`SELECT project,name FROM projects
      UNION ALL SELECT project,name FROM project_choices WHERE project NOT IN (SELECT project FROM projects)`).all()
    const counts = new Map()
    for (const { name } of rows) counts.set(name, (counts.get(name) || 0) + 1)
    for (const row of rows)
      if (counts.get(row.name) > 1) row.name += ' · ' + row.project.slice(-6)
    return rows
  }
  const all = () => ({
    recent: db
      .prepare('SELECT project FROM recent_projects ORDER BY seq DESC')
      .all()
      .map((row) => row.project),
    projects: projectList(),
    removedProjects: db.prepare('SELECT project,name FROM removed_projects').all(),
    tickets: db
      .prepare('SELECT body FROM tickets ORDER BY id DESC')
      .all()
      .map(parseTicket),
  })
  function get(id) {
    if (!Number.isSafeInteger(id)) throw Error('需要需求编号')
    const row = db.prepare('SELECT body FROM tickets WHERE id=?').get(id)
    if (!row) throw Error('未找到需求')
    return parseTicket(row)
  }
  function save(ticket) {
    // The unique column reserves the original binding. Verified successors
    // reference that owner and keep their actual conversation in the ticket.
    db.prepare('UPDATE tickets SET thread=?, body=? WHERE id=?')
      .run(ticket.threadRootId ? null : ticket.thread, JSON.stringify(ticket), ticket.id)
  }
  function hasSharedWork(ticket) {
    return !!db.prepare(`SELECT 1 FROM tickets WHERE id<>? AND json_extract(body,'$.threadRootId')=?
      AND json_extract(body,'$.status')<>'done' LIMIT 1`).get(ticket.id, ticket.threadRootId ?? ticket.id)
  }
  function complete(ticket) {
    archives.completed(ticket)
    const waiting = db.prepare(`SELECT body FROM tickets
      WHERE json_extract(body,'$.predecessorId')=? AND json_extract(body,'$.status')='waiting'`)
    for (const row of waiting.all(ticket.id)) {
      const next = parseTicket(row)
      // A successor may have been created before the predecessor was classified.
      if (next.threadRootId) {
        next.executionModel = ticket.executionModel ?? ticket.dispatchModel ?? ''
        if (ticket.category) next.category = ticket.category
      }
      flow.unlock(next, '前置任务 #' + ticket.id + ' 已验收，等待调度。')
      save(next)
    }
  }
  function projectContext(ticket) {
    const parent = get(ticket.parentId)
    const task = parent.plan.find(item => item.id === ticket.id)
    if (!task || parent.project !== ticket.project) throw Error('无法核对项目计划')
    const predecessors = parent.plan.filter(item => task.dependsOn.includes(item.code)).map(item => {
      const t = get(item.id)
      if (t.parentId !== parent.id || t.project !== ticket.project) throw Error('无法核对前置任务')
      const handoff = stage => t.events.findLast(e => e.action === 'advance' && e.stage === stage)?.note
      return { id: t.id, code: t.code, title: t.title, status: t.status,
        ...(t.status === 'done' && { implementation: handoff(3), verification: handoff(4) }) }
    })
    return { parentId: parent.id, requirement: parent.events[0].note, design: parent.design,
      supplements: parent.events.filter(e => e.author === 'user' && ['comment','return'].includes(e.action))
        .map(e => e.note),
      attachments: files.paths(parent), task, predecessors }
  }
  async function openThread(id) {
    const { thread } = get(id)
    if (!thread) throw Error('这条需求尚未绑定对话')
    if (!ids.test(thread))
      throw Error('原对话编号无效，请核对绑定记录')
    if (host) return host.open(get(id))
    try {
      await run(...openCommand('codex://threads/' + thread), { timeout: 5000 })
    } catch {
      throw Error('无法打开原对话，请检查本机 Codex 客户端后重试')
    }
    return { id }
  }
  function execute(name, args, route, createdThread) {
    const spec = tools.find((item) => item.name === name)
    if (!spec) throw Error('未知工具')
    if (args.reuseThread !== undefined && (typeof args.reuseThread !== 'boolean' || !args.predecessorId ||
        !(name === 'save_draft' || name === 'submit_ticket' || (name === 'change' && args.action === 'publish'))))
      throw Error('仅指定前置任务时可选择是否沿用对话')
    if (name.startsWith('file_')) return files.execute(name, args)
    if (name === 'open_board')
      return {
        message: resource.name,
        url: 'codex://plugins/agent-center@dolphin-local/app/open_board',
      }
    if (name === 'set_theme') {
      if (!themes.includes(args.theme)) throw Error('请选择浅色、深色或跟随系统')
      db.prepare("INSERT OR REPLACE INTO panel_preferences (name, value) VALUES ('theme', ?)").run(args.theme)
      return { theme: args.theme }
    }
    if (name === 'set_models') {
      const { models } = modelCatalog()
      const settings = {}
      for (const role of Object.keys(roles)) {
        checkModel(role, args[role], models)
        settings[role] = args[role]
      }
      db.prepare("INSERT OR REPLACE INTO panel_preferences (name, value) VALUES ('models', ?)").run(
        JSON.stringify(settings),
      )
      if (args.permission !== undefined) {
        if (args.permission !== '' && !permissions().includes(args.permission)) throw Error('执行权限不可用')
        db.prepare("INSERT OR REPLACE INTO panel_preferences(name, value) VALUES('permission',?)").run(args.permission)
      }
      return { modelSettings: settings, permission: permission() }
    }
    if (name === 'save_draft') {
      const project = flow.clean(args.project, 256)
      checkProject(project)
      if (typeof args.text !== 'string' || args.text.length > 4000 ||
          !mode.enum.includes(args.mode) || !complexity.enum.includes(args.complexity))
        throw Error('草稿内容或选项无效')
      if (!args.text) {
        db.prepare('DELETE FROM panel_drafts WHERE project=?').run(project)
        return { draftId: null }
      }
      if (args.predecessorId !== undefined)
        flow.checkPredecessor(project, args.mode, get(args.predecessorId))
      const saved = db.prepare(
        'INSERT OR REPLACE INTO panel_drafts (project,text,mode,complexity,predecessorId,reuseThread) VALUES (?,?,?,?,?,?)',
      ).run(project, args.text, args.mode, args.complexity, args.predecessorId ?? null,
        args.reuseThread === undefined ? null : Number(args.reuseThread))
      return { draftId: saved.lastInsertRowid }
    }
    if (name === 'save_reply_draft') {
      if (!Number.isSafeInteger(args.id) || !db.prepare('SELECT 1 FROM tickets WHERE id=?').get(args.id))
        throw Error('未找到需求')
      if (typeof args.text !== 'string' || args.text.length > 4000) throw Error('回复草稿内容无效')
      if (!args.text) {
        db.prepare('DELETE FROM reply_drafts WHERE id=?').run(args.id)
        return { draftId: null }
      }
      const saved = db.prepare('INSERT OR REPLACE INTO reply_drafts (id,text) VALUES (?,?)')
        .run(args.id, args.text)
      return { draftId: saved.lastInsertRowid }
    }
    if (name === 'snapshot') {
      const catalog = modelCatalog()
      const snapshot = all()
      snapshot.backgroundDispatch = true
      for (const ticket of snapshot.tickets)
        if (inFlight.has(ticket.id) || starting.has(ticket.id)) ticket.dispatching = true
      if (args.includeDrafts === true) {
        snapshot.destination = db.prepare("SELECT value FROM panel_preferences WHERE name='destination'").get()?.value
        snapshot.replyDrafts = db.prepare('SELECT * FROM reply_drafts').all()
        snapshot.drafts = db.prepare('SELECT * FROM panel_drafts').all()
        for (const draft of snapshot.drafts) {
          if (draft.predecessorId === null) delete draft.predecessorId
          if (draft.reuseThread === null) delete draft.reuseThread
          else draft.reuseThread = !!draft.reuseThread
        }
      }
      archives.refresh(snapshot.tickets)
      return { ...snapshot, permission: permission(), permissions: permissions(), theme: getTheme(), modelSettings: modelSettings(catalog.models), ...catalog }
    }
    if (name === 'list_tickets') {
      const project = args.project ?? null
      const rows = db
        .prepare(
          `SELECT body FROM tickets WHERE ? IS NULL OR json_extract(body,'$.project')=? ORDER BY id DESC LIMIT 50`,
        )
        .all(project, project)
      return {
        tickets: rows.map((row) => {
          const t = parseTicket(row)
          return {
            id: t.id,
            project: t.project,
            title: t.originalTitle == null ? flow.shortText(t.title) : t.title,
            description: t.description && flow.shortText(t.description),
            ...(t.mode === 'planning' && { mode: t.mode, total: t.plan?.length, completed: t.completed }),
            ...(t.parentId && { parentId: t.parentId, code: t.code }),
            category: t.category, ...(t.predecessorId && { predecessorId: t.predecessorId, reuseThread: !!t.threadRootId && !t.reusedFromId }),
            stage: flow.stages[t.stage],
            status: inFlight.has(t.id) || starting.has(t.id) ? '调度中' : flow.labels[t.status],
            version: t.events.length,
          }
        }),
      }
    }
    if (name === 'submit_ticket')
      return execute('change', {
        action: 'publish',
        project: args.project,
        note: args.note,
        request: args.request,
        complexity: args.complexity,
        mode: args.mode,
        predecessorId: args.predecessorId,
        reuseThread: args.reuseThread,
      }, route)
    if (name === 'use_project') {
      const project = flow.clean(args.project, 256)
      checkProject(project)
      db.prepare("INSERT OR REPLACE INTO panel_preferences (name, value) VALUES ('destination', ?)").run(project)
      return { project }
    }
    if (name === 'register_project') {
      const project = flow.clean(args.project, 256)
      const label = flow.clean(args.name, 120)
      db.prepare(
        'INSERT INTO projects VALUES (?,?) ON CONFLICT(project) DO UPDATE SET name=excluded.name',
      ).run(project, label)
      return { project, name: label }
    }
    if (name === 'rename_ticket') {
      const ticket = get(args.id)
      flow.rename(ticket, args.previousTitle, args.title)
      save(ticket)
      return { id: ticket.id, title: ticket.title }
    }
    if (name === 'read_ticket') {
      const ticket = get(args.id)
      return {
        ticket,
        ...(ticket.parentId && { context: projectContext(ticket) }),
        attachments: files.paths(ticket),
        version: ticket.events.length,
        stageName: flow.stages[ticket.stage],
      }
    }
    if (name === 'read_conclusion') {
      const ticket = get(args.id)
      return { version: ticket.events.length, answer: conclusion(ticket) ?? null }
    }
    if (!spec.inputSchema.properties.action.enum.includes(args.action)) throw Error('不支持此操作')
    if (args.questions !== undefined && name !== 'report') throw Error('仅执行回报可提出问题')
    if (args.predecessorId !== undefined && args.action !== 'publish') throw Error('仅发布时可指定前置任务')
    let ticket
    const ids = args.files ?? []
    if (
      args.files !== undefined &&
      (name !== 'change' || !['publish', 'comment'].includes(args.action) || !Array.isArray(ids))
    )
      throw Error('仅发布和回复支持附件')
    if (args.action === 'publish') {
      const requested = args.complexity === undefined ? 'normal' : args.complexity
      if (!complexity.enum.includes(requested)) throw Error('请选择需求类型')
      const request = flow.clean(args.request, 100)
      const project = flow.clean(args.project, 256)
      const row = db.prepare('SELECT id FROM tickets WHERE request=?').get(request)
      if (row) {
        ticket = get(row.id)
        if (
          ticket.project !== project ||
          ticket.predecessorId !== args.predecessorId ||
          (args.predecessorId && (!!ticket.threadRootId && !ticket.reusedFromId) !== (args.reuseThread !== false)) ||
          (ticket.mode ?? 'single') !== (args.mode ?? 'single') ||
          (ticket.requestedComplexity ?? 'normal') !== requested ||
          ticket.events[0].note !== flow.clean(args.note) ||
          JSON.stringify(ticket.events[0].files?.map((f) => f.file) ?? []) !== JSON.stringify(ids)
        )
          throw Error('请求编号冲突')
        return {
          id: ticket.id,
          version: ticket.events.length,
          status: ticket.status,
          stage: ticket.stage,
          complexity: ticket.complexity,
          executionModel: ticket.executionModel ?? ticket.dispatchModel,
          requiresPlanApproval: ticket.requiresPlanApproval,
          duplicate: true,
          ...(args.background && { ticket }),
        }
      } else {
        rememberPublication(project)
        const predecessor = args.predecessorId === undefined ? undefined : get(args.predecessorId)
        const id = db.prepare('INSERT INTO tickets (request) VALUES (?)').run(request).lastInsertRowid
        ticket = flow.create(id, project, args.note, route?.summary, args.mode, predecessor, args.reuseThread)
        ticket.requestedComplexity = requested
        if (ticket.threadRootId) {
          ticket.executionModel = predecessor.executionModel ?? predecessor.dispatchModel ?? ''
          if (predecessor.status === 'done' && ['archived', 'sending', 'restoring'].includes(predecessor.archive?.state))
            throw Error('前置对话已归档或正在变更，请先恢复对话或取消沿用。')
        }
        const attachmentOnly = ticket.events[0].note.startsWith('附件 · ')
        if (attachmentOnly && requested === 'auto') throw Error('自动判断需要需求正文，请补充文字或手动选择类型')
        if (args.background && analyzeRequest && !attachmentOnly) ticket.needsRouting = true
        else applyRoute(ticket, requested, route)
      }
    } else {
      const author = name === 'report' ? 'agent' : 'user'
      const original = get(args.id)
      if (original.needsRouting) throw Error('请先完成任务调度')
      if (original.threadRootId && ['claim', 'bind'].includes(args.action))
        throw Error('此任务沿用前置对话，请通过看板调度')
      ticket = flow.update(original, args, author)
      ticket.events.at(-1).author = author
      if (host && args.action === 'claim' && createdThread) ticket.pendingSession = createdThread
      if (host && args.action === 'bind' && ticket.pendingSession === ticket.thread) {
        ticket.createdThread = ticket.thread
        delete ticket.pendingSession
      }
      if (args.action === 'bind' && createdThread === ticket.thread) ticket.createdThread = createdThread
      // Approval, child allocation, progress and unlocks share the caller's write transaction.
      if (args.action === 'approve' && ticket.mode === 'planning') {
        const insert = db.prepare('INSERT INTO tickets DEFAULT VALUES')
        const children = flow.createChildren(ticket, () => insert.run().lastInsertRowid, () => {
          const { models } = modelCatalog()
          const model = modelSettings(models).complex
          checkModel('complex', model, models)
          return model
        })
        children.forEach(save)
      }
      if (ticket.parentId && args.action === 'accept') {
        const parent = get(ticket.parentId)
        const next = flow.completeChild(parent, ticket, get)
        if (next) save(next)
        else complete(parent)
        save(parent)
      }
      if (ticket.status === 'done') complete(ticket)
    }
    if (ids.length) ticket.events.at(-1).files = files.bind(ticket, ids)
    save(ticket)
    // A different panel may have replaced the draft while the model was working.
    if (args.action === 'publish' && Number.isSafeInteger(args.draftId))
      db.prepare('DELETE FROM panel_drafts WHERE project=? AND draftId=?').run(ticket.project, args.draftId)
    if (name === 'change' && args.action === 'comment' && Number.isSafeInteger(args.draftId))
      db.prepare('DELETE FROM reply_drafts WHERE id=? AND draftId=?').run(ticket.id, args.draftId)
    return {
      id: ticket.id,
      version: ticket.events.length,
      status: ticket.status,
      stage: ticket.stage,
      ...(args.background && { ticket }),
      ...(ticket.threadRootId && { threadRootId: ticket.threadRootId }),
      complexity: ticket.complexity,
      executionModel: ticket.executionModel ?? ticket.dispatchModel,
      requiresPlanApproval: ticket.requiresPlanApproval,
    }
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw e
    }
  }
  const starting = new Set()
  // Keep only the last request size, never model input or provider metadata.
  function recordPressure(id, sample) {
    const used = sample?.tokenUsage?.last?.totalTokens
    const limit = sample?.tokenUsage?.modelContextWindow
    if (!sample?.turnId || !Number.isFinite(used) || !(limit > 0)) return
    const pressure = { threadId:sample.threadId, turnId:sample.turnId,
      tokenUsage:{last:{totalTokens:used},modelContextWindow:limit} }
    db.prepare("UPDATE tickets SET body=json_set(body,'$.pressure',json(?)) WHERE id=? AND json_extract(body,'$.thread')=?")
      .run(JSON.stringify(pressure),id,sample.threadId)
  }
  function available(ticket) {
    const rows = db.prepare("SELECT body FROM tickets WHERE json_extract(body,'$.project')=?").all(ticket.project)
    return flow.candidates(ticket,rows.map(parseTicket),permission(),modelCatalog().defaultModel)
  }
  async function forwardUpdate({ id, version }) {
    const ticket = get(id)
    const event = ticket.events.at(-1)
    if (['done', 'running'].includes(ticket.status) || !ids.test(ticket.thread) ||
        event.author !== 'user' || !['comment', 'approve', 'return'].includes(event.action) ||
        ticket.events.length !== version || ticket.forwardedVersion >= version)
      throw Error('记录已更新或已请求转达，请核对原对话。')
    // Claim before sending, across all open panels. An unknown receipt must
    // not allow the same event to start another turn on a retry.
    function reserve() {
      const result = db.prepare(`UPDATE tickets SET body=json_set(body,'$.forwardedVersion',?)
        WHERE id=? AND json_extract(body,'$.thread')=? AND json_array_length(body,'$.events')=?
        AND COALESCE(json_extract(body,'$.forwardedVersion'),0)<?`)
        .run(version, id, ticket.thread, version, version)
      if (!result.changes) throw Error()
    }
    function interrupted(approval) {
      transaction(() => {
        const current = get(id)
        if (current.thread === ticket.thread && current.status === 'active' && current.events.length === version)
          execute('report', { id, version, action: 'block', note: approval ? '后台需要授权，请打开原对话核对后继续。' : '后台执行中断，请打开原对话核对后继续。' })
      })
    }
    if (host) return host.forward(ticket, reserve)
    return forwardTicket(ticket, connect, inspect, reserve, (ok, approval, usage) => {
      recordPressure(id, usage)
      if (!ok || approval) interrupted(approval)
    })
  }
  async function startShared(ticket, candidate) {
    const { id } = ticket
    const previous = candidate ?? get(ticket.predecessorId)
    const owner = get(candidate ? previous.threadRootId ?? previous.id : ticket.threadRootId)
    if (previous.status !== 'done' || previous.project !== ticket.project || owner.project !== ticket.project ||
        previous.thread !== owner.thread || !ids.test(previous.thread))
      throw Error('无法核对前置任务的对话，未创建新对话。')
    function checkTurn() {
      if (candidate) {
        if (!available(ticket).some(t => t.id === previous.id && t.thread === previous.thread &&
              t.archive?.turn === previous.archive.turn)) throw Error('对话已被占用')
        return
      }
      const others = db.prepare(`SELECT body FROM tickets WHERE json_extract(body,'$.threadRootId')=?
        AND json_extract(body,'$.status') NOT IN ('done','waiting')`).all(ticket.threadRootId).map(parseTicket)
      if (flow.ahead(ticket, others)) throw Error('请等同一对话中的前一项任务验收。')
    }
    if (!candidate) checkTurn()
    let bound
    function reserve(info, compact) {
      transaction(() => {
        const current = get(id)
        if (current.status !== 'queued' || current.events.length !== ticket.events.length ||
            current.executionModel !== ticket.executionModel || current.threadRootId !== ticket.threadRootId)
          throw Error('记录已更新，请刷新后核对')
        checkTurn()
        const next = candidate ? flow.bindReused(current,previous) : flow.bindShared(current,previous)
        next.sessionSettings = previous.sessionSettings
        if (compact) next.events.at(-1).note += '已请求宿主压缩上下文。'
        // A successor may already be waiting on this previously unbound card.
        if (candidate) db.prepare(`UPDATE tickets SET body=json_set(body,'$.threadRootId',?)
          WHERE json_extract(body,'$.threadRootId')=? AND json_extract(body,'$.status')='waiting'`)
          .run(next.threadRootId,id)
        next.previousTurn = info.turn
        next.threadOrigin = { claim: owner.events.find(e => e.action === 'claim')?.at,
          bind: owner.events.find(e => e.action === 'bind')?.at }
        if (owner.createdThread === owner.thread) next.createdThread = owner.thread
        save(next)
        bound = next
      })
    }
    function block(note) {
      if (!bound) return
      transaction(() => {
        const current = get(id)
        if (current.status === 'active' && current.events.length === bound.events.length)
          execute('report', { id, version: current.events.length, action: 'block', note })
      })
    }
    try {
      if (host) return await host.forward(ticket, reserve, previous, !!candidate)
      return await forwardTicket(ticket, connect, inspect, reserve,
        (ok, approval, usage) => {
          recordPressure(id, usage)
          block(approval ? '后台需要授权，请打开原对话核对后继续。' : ok ? flow.missingReport : '后台执行中断，请打开原对话核对后继续。')
        }, previous, !!candidate)
    } catch (error) {
      // Once bound even an unknown receipt must never fall through to another conversation.
      if (candidate && !bound) return null
      block(error.message)
      throw error
    }
  }
  async function startPublished({ id, version, replaceModel }) {
    const ticket = get(id)
    if (ticket.needsRouting) throw Error('请先完成任务调度')
    if (starting.has(id) || !['queued', 'claiming'].includes(ticket.status) || ticket.events.length !== version)
      throw Error('记录已更新，请刷新核对')
    if (replaceModel !== undefined) {
      const { models } = modelCatalog()
      if (ticket.status !== 'queued' || ticket.threadRootId || !ticket.executionModel ||
          models.includes(ticket.executionModel) || replaceModel !== modelSettings(models)[ticket.complexity])
        throw Error('模型选择已更新，请先刷新看板核对。')
      checkModel(ticket.complexity, replaceModel, models)
      transaction(() => {
        const current = get(id)
        if (current.events.length !== version || current.executionModel !== ticket.executionModel) throw Error('请刷新看板')
        current.executionModel = ticket.executionModel = replaceModel
        save(current)
      })
    }
    if (ticket.status === 'claiming') {
      try {
        const thread = host ? await host.reconcile(ticket) : findClaimedThread(ticket)
        if (!ids.test(thread)) throw Error()
        transaction(() => execute('report', {
          id, version, action: 'bind', thread, note: '已核对并绑定已有专属对话，请打开原对话核对执行进度。',
        }))
        return { id, reconciled: true }
      } catch {
        throw Error('暂时无法核对唯一的专属对话，未重复创建。请在 Codex 中核对。')
      }
    }
    // Verify the published version at claim time. Comments can arrive while creating the thread.
    function report(action, note, thread, onlyIfNoProgress = false, metadata) {
      if (action === 'usage') return recordPressure(id,metadata)
      return transaction(() => {
        const current = get(id)
        if (action === 'block' && (current.thread !== thread || current.status !== 'active')) return
        if (action === 'claim' && current.executionModel !== ticket.executionModel) throw Error('任务模型已变更')
        if (onlyIfNoProgress && current.stage !== 0 && current.mode !== 'planning') return
        if (action === 'claim' && current.threadRootId) throw Error('任务已有指定对话')
        const result = execute('report', {
          id, version: action === 'claim' ? version : current.events.length, action, note, thread,
        }, undefined, thread)
        if (action === 'bind' && metadata) {
          const bound = get(id)
          bound.sessionSettings = metadata
          save(bound)
        }
        return result
      })
    }
    starting.add(id)
    try {
      if (ticket.threadRootId) return await startShared(ticket)
      const selected = permission()
      if (selected && !permissions().includes(selected)) throw Error('执行权限已不可用，请重新设置')
      for (const previous of available(ticket)) {
        const result = await startShared(ticket,previous)
        if (result) return { ...result, reusedFromId:previous.id }
      }
      if (host) return await host.start(ticket, report, selected)
      return await startTicket(ticket, report, connect, selected)
    } finally {
      starting.delete(id)
    }
  }
  const inFlight = new Set()
  function applyRoute(ticket, requested, route) {
    const major = flow.isMajorDatabaseChange(ticket.events[0].note, route?.summary)
    const level = major ? 'complex' : requested === 'auto' ? route?.summary?.complexity : requested
    if (!['normal', 'complex'].includes(level)) throw Error('未能判断需求类型，请手动选择')
    ticket.complexity = level
    if (!ticket.threadRootId) {
      const { models } = modelCatalog()
      const model = (route?.settings ?? modelSettings(models))[level]
      checkModel(level, model, models)
      ticket.executionModel = model
    }
    if (route?.model) ticket.routingModel = route.model
  }
  async function summarize(note, catalog, settings) {
    const model = settings.dispatch || catalog.defaultModel
    if (!model) throw Error('请先设置调度模型')
    checkModel('dispatch', model, catalog.models)
    const summary = await analyzeRequest(note, model)
    return { summary, model, settings }
  }
  async function routeRequest(args) {
    const requested = args.complexity === undefined ? 'normal' : args.complexity
    if (!complexity.enum.includes(requested)) throw Error('请选择需求类型')
    const request = flow.clean(args.request, 100)
    if (db.prepare('SELECT 1 FROM tickets WHERE request=?').get(request)) return
    if (inFlight.has(request)) throw Error('正在判断同一需求，请稍后核对')
    const project = flow.clean(args.project, 256)
    checkProject(project)
    const note = flow.clean(args.note)
    if (note.startsWith('附件 · ')) {
      if (requested === 'auto') throw Error('自动判断需要需求正文，请补充文字或手动选择类型')
      return
    }
    return classify(request, note, requested)
  }
  async function classify(key, note, requested) {
    const catalog = modelCatalog()
    const settings = modelSettings(catalog.models)
    // Validate the actual execution model after classification, even for a normal request.
    inFlight.add(key)
    try {
      return await summarize(note, catalog, settings)
    } catch {
      if (requested === 'auto') throw Error('自动判断失败，请检查 Codex 登录和调度模型，或手动选择普通、复杂需求。')
      // A missing summary must not prevent dispatch with an explicit execution model.
      return { settings }
    } finally {
      inFlight.delete(key)
    }
  }
  async function routeTicket({ id, complexity: override }) {
    const ticket = get(id)
    if (!ticket.needsRouting || inFlight.has(id)) throw Error('已请求调度，请刷新核对')
    const requested = override ?? ticket.requestedComplexity
    if (!complexity.enum.includes(requested)) throw Error('请选择需求类型')
    const note = ticket.events[0].note
    const route = await classify(id, note, requested)
    return transaction(() => {
      // Another panel may have renamed this card or accepted its predecessor.
      const current = get(id)
      if (!current.needsRouting) throw Error('已请求调度，请刷新核对')
      applyRoute(current, requested, route)
      if (route.summary) {
        if (current.originalTitle == null) current.title = flow.shortText(route.summary.title, 24)
        current.description = flow.shortText(route.summary.description)
        if (!current.threadRootId) current.category = flow.category(note, route.summary.category)
      }
      delete current.needsRouting
      save(current)
      return { ticket: current }
    })
  }
  const summarizing = new Set()
  async function summarizeTicket({ id }) {
    const ticket = get(id)
    if (ticket.description && flow.shortText(ticket.description) === ticket.description) return { id }
    const note = ticket.events[0].note
    if (!ticket.thread || note.startsWith('附件 · ')) throw Error('需要已绑定对话且有需求正文的任务')
    if (summarizing.has(id)) throw Error('正在生成任务摘要，请稍后核对')
    summarizing.add(id)
    try {
      const catalog = modelCatalog()
      const { summary, model } = await summarize(note, catalog, modelSettings(catalog.models))
      // A manual name may have been saved while the summary was being generated.
      db.prepare(`UPDATE tickets SET body=json_set(body,
        '$.title', CASE WHEN json_extract(body,'$.originalTitle') IS NULL THEN ? ELSE json_extract(body,'$.title') END,
        '$.description',?,'$.summaryModel',?)
        WHERE id=? AND json_extract(body,'$.description') IS ?`)
        .run(ticket.description ? ticket.title : summary.title, flow.shortText(summary.description),
          model, id, ticket.description ?? null)
      return { id }
    } finally {
      summarizing.delete(id)
    }
  }
  function handle({ id, method, params = {} }) {
    if (id === undefined) return
    const reply = { jsonrpc: '2.0', id }
    switch (method) {
      case 'initialize':
        return {
          ...reply,
          result: {
            protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(
              params.protocolVersion,
            )
              ? params.protocolVersion
              : '2025-11-25',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: manifest.name, version: manifest.version },
          },
        }
      case 'ping':
        return { ...reply, result: {} }
      case 'resources/list':
        return { ...reply, result: { resources: [resource] } }
      case 'resources/templates/list':
        return { ...reply, result: { resourceTemplates: [] } }
      case 'resources/read':
        if (params.uri !== resource.uri)
          return { ...reply, error: { code: -32602, message: '未知资源' } }
        return { ...reply, result: { contents: [{ ...resource, text: html(getTheme()) }] } }
      case 'tools/list':
        return { ...reply, result: { tools } }
      case 'tools/call': {
        const args = params.arguments ?? {}
        const failure = (e) => {
          return { ...reply, result: { isError: true, content: [{ type: 'text', text: e.message }] } }
        }
        const success = (data) => ({
          ...reply,
          result: {
            structuredContent: data,
            content: [
              { type: 'text', text: params.name === 'file_read' ? '附件片段' :
                params.name === 'read_conclusion' ? '原对话结论' :
                data.drafts ? '面板数据与本机草稿' : JSON.stringify(data) },
            ],
          },
        })
        if (isRuntime(params.name)) {
          if (!runService) return params.name === 'list_services' ? success({ services: [] }) : failure(Error('未连接运行中心'))
          return runService(params.name, args).then(success, failure)
        }
        // Never acquire a board write lock while reading the host's history.
        if (params.name === 'read_conclusion') {
          try { return success(execute(params.name, args)) }
          catch { return failure(Error('暂时无法读取原对话结论')) }
        }
        if (params.name === 'route_ticket') return routeTicket(args).then(success, failure)
        if (params.name === 'start_ticket') return startPublished(args).then(success, failure)
        if (params.name === 'summarize_ticket') return summarizeTicket(args).then(success, failure)
        if (params.name === 'forward_ticket') return forwardUpdate(args).then(success, failure)
        if (params.name === 'open_thread') return openThread(args.id).then(success, failure)
        if (params.name === 'manage_thread') {
          if (!['archive', 'restore'].includes(args.operation)) return failure(Error('请选择归档或恢复'))
          return archives.run(args.id, args.operation, args.revision)
            .then(result => args.operation === 'restore' ? openThread(result.id) : result)
            .then(success, failure)
        }
        // Only panel initialization requests a sync. Read Codex outside the
        // snapshot transaction so a failed import can fall back to the cache.
        let syncFailed = false
        if (params.name === 'snapshot' && args.syncProjects === true && projectSource) {
          try { saveProjectChoices(file, projectSource()) }
          catch { syncFailed = true }
        }
        const finish = (route) => {
          try {
            const result = transaction(() => execute(params.name, args, route))
            if (syncFailed) result.projectSyncFailed = true
            if (params.name === 'snapshot' && file !== ':memory:') {
              if (host) result.activity = host.activity(result.tickets)
              else {
                flagDeniedReports(result.tickets)
                result.activity = readActivity(result.tickets)
              }
            }
            return success(result)
          } catch (e) {
            return failure(e)
          }
        }
        // Never hold a SQLite transaction while awaiting a model response.
        const publish = params.name === 'submit_ticket' ||
          (params.name === 'change' && args.action === 'publish' && !args.background)
        const response = publish && analyzeRequest ? routeRequest(args).then(finish, failure) : finish()
        if (params.name !== 'submit_ticket' || args.dispatch !== true) return response
        return Promise.resolve(response).then(async reply => {
          const card = reply.result.structuredContent
          if (!card || card.duplicate || card.status !== 'queued') return reply
          try {
            const result = await startPublished(card)
            const current = get(card.id)
            return success({ ...card,...result,status:current.status,version:current.events.length })
          } catch (error) {
            const current = get(card.id)
            return success({ ...card,status:current.status,version:current.events.length,dispatchError:error.message })
          }
        })
      }
      default:
        return { ...reply, error: { code: -32601, message: 'Method not found' } }
    }
  }
  handle.close = () => db.close()
  handle.get = get
  handle.tickets = () => all().tickets
  return handle
}

export async function serve() {
  const dir = dirname(boardFile)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let catalog
  const handle = createHandler(boardFile, undefined, () => catalog ?? localModels())
  async function refreshCatalog() {
    let session
    try {
      session = (await connectProject()).session
      const models = []
      let cursor
      do {
        const result = await session.request('model/list', { cursor, limit: 100 })
        for (const item of result.data) if (!item.hidden && item.id) models.push(item)
        cursor = result.nextCursor
      } while (cursor && models.length < 1000)
      const { defaultModel } = localModels()
      const ids = models.map(m => m.id)
      if (ids.length) catalog = {
        models: ids,
        defaultModel: ids.includes(defaultModel) ? defaultModel : models.find(m => m.isDefault)?.id || '',
      }
    } catch { catalog = undefined }
    finally { session?.close() }
  }
  // Record only lifecycle milestones, never project names, input or attachments.
  const startup = { version: manifest.version, startedAt: new Date().toISOString() }
  function observed(step) {
    if (!step || startup[step]) return
    startup[step]=new Date().toISOString()
    try {
      writeFileSync(join(dir,'last-start.json'),JSON.stringify(startup),{mode:0o600})
    } catch { /* Diagnostics must not affect MCP replies. */ }
  }
  async function respond(line) {
    try {
      const request = JSON.parse(line)
      if (request.method === 'tools/call' && request.params?.name === 'snapshot' && request.params.arguments?.syncProjects) {
        await Promise.race([refreshCatalog(), new Promise(resolve => setTimeout(resolve, 3500).unref())])
      }
      const reply = await handle(request)
      if(reply?.result && !reply.result.isError) {
        if (request.method === 'initialize') observed('initialized')
        if (request.method === 'tools/list') observed('toolsListed')
        if (request.method === 'resources/read') observed('panelRead')
        if (request.method === 'tools/call' && request.params?.name === 'snapshot') observed('panelConnected')
      }
      if (reply) console.log(JSON.stringify(reply))
    } catch {
      console.log(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }),
      )
    }
  }
  for await (const line of createInterface({ input: process.stdin })) void respond(line)
}

if (import.meta.main) await serve()
