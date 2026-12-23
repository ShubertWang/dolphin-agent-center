// Both the offline demo and the MCP tools use these transitions.
const Flow = (() => {
  const stages = ['需求', '设计', '实现', '测试', '验收']
  const missingReport = '本轮未回报阶段结果，请打开原对话核对。'
  const deniedReport = '阶段回报未获授权，请在原对话中继续。'
  function isReportBlock(event) {
    return event.action === 'block' && event.author === 'agent' && !event.questions?.length &&
      event.note === missingReport
  }
  const labels = {
    waiting: '等待前序',
    running: '分步执行中',
    queued: '待调度',
    claiming: '待核对',
    active: '进行中',
    plan: '待确认方案',
    blocked: '有阻塞',
    review: '待验收',
    done: '已完成',
  }
  const actions = {
    queued: ['claim'],
    claiming: ['bind'],
    active: ['advance', 'block'],
    plan: ['approve', 'return'],
    blocked: ['resume', 'return'],
    review: ['accept', 'return'],
    done: [],
  }
  function requireValue(valid, explanation) {
    if (!valid) throw Error(explanation)
  }
  function clean(value, limit = 4000) {
    requireValue(
      typeof value === 'string' && value.trim() && value.length <= limit,
      '内容为空或超出长度限制',
    )
    return value.trim()
  }
  // Display names are independent of the workflow version and of the original thread name.
  function rename(ticket, previousTitle, value) {
    requireValue(typeof value === 'string' && value.trim() && value.trim().length <= 60 &&
      !/[\r\n]/.test(value), '请输入 1 至 60 个字符的单行标题')
    const title = value.trim()
    if (title === ticket.title) return
    requireValue(previousTitle === ticket.title, '标题已更新，请取消后重新编辑')
    ticket.originalTitle ??= ticket.title
    ticket.title = title
  }
  // Old descriptions, plan goals and questions may contain several sentences or options.
  function shortText(text, limit = 25) {
    const first = text.trim().split(/\r?\n|(?<=[。！？!?])|(?<=\.)\s/u, 1)[0].replace(/\s+/g, ' ').trim()
    const chars = Array.from(first)
    return chars.length <= limit ? first : chars.slice(0, limit - 1).join('').trimEnd() + '…'
  }
  // Complexity selects an execution model. Only user instructions request a design review.
  function instructionText(text) {
    if (text.startsWith('附件 · ')) return ''
    return text.replace(/“[^”]*”|「[^」]*」|`[^`]*`|"[^"]*"/g, '').replace(/[ \t]/g, '')
  }
  function validTableCounts({ newTableCount, changedTableCount }) {
    return [newTableCount, changedTableCount].every(n => Number.isSafeInteger(n) && n >= 0)
  }
  // Demo, older plans and missing summaries have no structured table counts.
  function tableCounts(text) {
    const created = new Set(), changed = new Set()
    let newTableCount = 0, changedTableCount = 0
    const clauses = instructionText(text).replace(/两/g, '二')
      .split(/[，。！？；,;!?+＋\n]|(?:、|并且?|且|但是?|同时|然后|以及)(?=新建|新增|建表|创建|改|调整|修改|增加|给)/)
    for (const clause of clauses) {
      if (/不涉及|无需|不用|不做|不改|不加|不建|不新增|不增加|不要|不需要|没有新增|不变|校对|错别字/.test(clause)) continue
      const count = clause.match(/(\d+|[零一二三四五六七八九十]+)(?:张[^表、]{0,10}|个?(?:不同的?)?(?:数据)?)表/) ||
        clause.match(/表(\d+|[零一二三四五六七八九十]+)张/)
      const add = /(?:新增|新建|创建|增加|添加|新加|加|建)(?:(?!字段|索引|约束|到|至).){0,20}?(?<!列|报|图|课|时刻)表(?:$|[、和及与]|并|用于|来|以存|记录|存储|保存|[\d零一二三四五六七八九十]+张)/.test(clause)
      const structure = /字段|列名|表结构|索引|约束|主键|外键|[一二三四五六七八九十\d]列/.test(clause)
      const edit = (structure && /改|调整|增|加|删|移除|变更/.test(clause)) ||
        /(?:改|调整|变更).*(?<!列|报|图|课|时刻)表$/.test(clause)
      if (!add && !edit) continue
      if (count) {
        const value = count[1]
        const n = /^\d+$/.test(value) ? Number(value) : value.includes('十') ? 10 : '零一二三四五六七八九'.indexOf(value)
        if (add) newTableCount = Math.max(newTableCount, n)
        else changedTableCount = Math.max(changedTableCount, n)
        continue
      }
      if (add) newTableCount = Math.max(newTableCount, 1)
      for (const [name] of clause.matchAll(/[\p{L}\d_]+?(?<!列|报|图)表/gu)) {
        const key = name.replace(/^(?:给|在|为|和|及|与|调整|修改|新增|新建|创建|增加|添加|新加|加|建)/, '')
        if (key) (add ? created : changed).add(key)
      }
    }
    return { newTableCount: Math.max(created.size, newTableCount), changedTableCount: Math.max(changed.size, changedTableCount) }
  }
  function isMajorDatabaseChange(text, counts = {}) {
    const { newTableCount, changedTableCount } = validTableCounts(counts) ? counts : tableCounts(text)
    return newTableCount >= 3 || changedTableCount >= 5
  }
  function planPreference(text, previous = false) {
    let required = previous
    for (const clause of instructionText(text).split(/[，。！？；,;!?\n]/)) {
      if (/(?:部署|上线|发布|合并|推送)(?:前|时|之前)/.test(clause)) continue
      const skipReview =
        /(?:不需要|无需|不用|不要|不必|不想)(?:再|先)?(?:等待?|让|给)?(?:我)?(?:确认|审核|看方案|方案确认)/.test(
          clause,
        ) ||
        /(?:不需要|无需|不用|不要|不必)先.{0,12}方案/.test(clause) ||
        /^(?:然后|之后|接着)?直接(?:实现|开发|做|实施|改代码)/.test(clause) ||
        /(?:设计|方案)(?:做|写|出|设计)?(?:好|完|完成|定稿)(?:之?后|了)?(?:就)?直接(?:改|做|动|写|实现|开发|制作|实施)/.test(
          clause,
        )
      if (skipReview) {
        required = false
        continue
      }
      const planFirst =
        /(?:先|只)(?:帮我|给我|让我|给出|提供|出|做|写|拟|提交|设计|给|整理|拿出|制定|想|看){0,3}(?:一?个|一?份|一?版|一下|一?套)?(?:修改|解决|技术|实施|实现|设计|调整|优化|开发)?(?:方案|设计稿)/.test(
          clause,
        ) || /^(?:请)?(?:先|只)(?:做)?设计(?:一下)?$/.test(clause)
      const waitForMe =
        /方案(?:先)?(?:给我|让我|等我|由我|需要我|需我)(?:看|过目|确认|审核|审批)/.test(clause) ||
        /(?:等我|让我|给我|我先|我|方案)(?:确认|审核|同意)(?:方案)?(?:之?后|了)?再(?:改|做|动|写|实现|开发|制作|实施|继续)/.test(
          clause,
        ) ||
        /(?:等我|让我|给我|由我)确认方案|^(?:请)?(?:先)?等我确认$/.test(clause)
      if (planFirst || waitForMe) required = true
    }
    return required
  }
  function validPlanQuote(events, quote) {
    // A newer request to proceed overrides an earlier request for review.
    if (!/先|等|确认|审|过目|点头|同意|批准|看|再做|再改|再动|review|approv/i.test(quote)) return false
    let found = false
    for (const event of events) {
      if (
        event.action !== 'publish' &&
        !(event.author === 'user' && ['comment', 'return'].includes(event.action))
      )
        continue
      if (
        event.note.includes(quote) &&
        instructionText(event.note).includes(quote.replace(/[ \t]/g, ''))
      )
        found = true
      if (found && !planPreference(event.note, true)) found = false
    }
    return found
  }
  // Stable topological order. Ready siblings retain the planner's preferred order.
  function orderedPlan(input) {
    requireValue(Array.isArray(input) && input.length && input.length <= 50, '请提交包含 1 到 50 项任务的计划')
    const pending = new Map()
    for (const item of input) {
      const code = clean(item?.code, 24)
      requireValue(/^[A-Za-z][A-Za-z0-9_-]*$/.test(code) && !pending.has(code), '任务编号无效或重复')
      const deps = item.dependsOn
      requireValue(Array.isArray(deps) && new Set(deps).size === deps.length, '请检查前置任务列表')
      if (item.newTableCount !== undefined || item.changedTableCount !== undefined)
        requireValue(validTableCounts(item), '请同时填写新增表数和修改字段的已有表数，均为非负整数')
      pending.set(code, { code, title: clean(item.title, 120), goal: clean(item.goal, 1600),
        acceptance: clean(item.acceptance, 1200), dependsOn: [...deps],
        ...(validTableCounts(item) && { newTableCount: item.newTableCount, changedTableCount: item.changedTableCount }) })
    }
    for (const item of pending.values())
      requireValue(item.dependsOn.every(code => pending.has(code)), item.code + ' 引用了不存在的前置任务')
    const result = []
    while (pending.size) {
      const next = [...pending.values()].find(item => item.dependsOn.every(code => !pending.has(code)))
      requireValue(next, '任务之间存在循环依赖')
      pending.delete(next.code)
      result.push(next)
    }
    return result
  }
  function checkPredecessor(project, mode, predecessor) {
    requireValue(mode === 'single', '仅单任务可指定前置任务')
    requireValue(predecessor?.project === project, '请选择同项目已有的前置任务')
  }
  const categories = [
    ['请款', /请款|付款申请/], ['商品配置', /商品配置|商品管理|商品规格|商品属性|商品分类|SKU/i],
    ['基础数据', /基础数据|基础资料|主数据|数据字典/], ['订单', /订单|下单/],
  ]
  function category(note, suggested) {
    const label = typeof suggested === 'string' ? suggested.trim() : ''
    if (/^[\p{L}\d]{1,16}$/u.test(label) && !['综合','通用','其他','未知'].includes(label))
      return categories.find(([,pattern]) => pattern.test(label))?.[0] ?? label
    const hits = categories.filter(([,pattern]) => pattern.test(note))
    return hits.length === 1 ? hits[0][0] : '综合'
  }
  // Only the most recently accepted card for each conversation may offer it.
  // An unfinished successor reserves the entire conversation, even before binding.
  function candidates(ticket, tickets, permission, defaultModel) {
    const latest = new Map(), occupied = new Set()
    for (const t of tickets) {
      if (t.project !== ticket.project || ticket.id === t.id) continue
      const root = t.threadRootId ?? t.id
      if (t.status !== 'done' || ['sending','restoring','unknown'].includes(t.archive?.state)) {
        occupied.add(root)
        continue
      }
      if (t.id === ticket.predecessorId) occupied.add(root)
      const other = latest.get(root)
      if (!other || t.events.at(-1).at > other.events.at(-1).at ||
          (t.events.at(-1).at === other.events.at(-1).at && t.id > other.id)) latest.set(root,t)
    }
    const target = ticket.executionModel || defaultModel
    return [...latest.values()].filter(t => !occupied.has(t.threadRootId ?? t.id) &&
      t.createdThread && t.createdThread === t.thread && t.category === ticket.category &&
      t.archive?.state !== 'archived' && t.archive?.turn && t.sessionSettings?.permission === permission &&
      (target ? t.sessionSettings.model === target : !t.executionModel))
      .sort((a,b) => b.events.at(-1).at - a.events.at(-1).at || b.id - a.id)
  }
  function idle(t, info) {
    return !!(info?.managed && info.idle && info.turn && (!t || info.turn === t.archive?.turn) &&
      !info.busy && !info.queued && !info.pending && !info.awaiting && !info.pinned && !info.archived &&
      !info.denied && !info.interrupted)
  }
  function highPressure(used, capacity) {
    return Number.isFinite(used) && Number.isFinite(capacity) && capacity > 0 && used >= capacity * 0.8
  }
  function create(id, project, content, summary, mode = 'single', predecessor, reuseThread = true) {
    requireValue(['single', 'planning'].includes(mode), '请选择执行模式')
    if (predecessor) checkPredecessor(project, mode, predecessor)
    const status = predecessor && predecessor.status !== 'done' ? 'waiting' : 'queued'
    const note = clean(content)
    return {
      id,
      project,
      category: predecessor && reuseThread && predecessor.category || category(note, summary?.category),
      title: shortText(summary?.title ?? note, 24),
      ...(summary && { description: shortText(summary.description) }),
      ...(mode === 'planning' && { mode }),
      ...(predecessor && { predecessorId: predecessor.id }),
      ...(predecessor && reuseThread && { threadRootId: predecessor.threadRootId ?? predecessor.id }),
      requiresPlanApproval: mode === 'planning' || planPreference(note),
      stage: 0,
      status,
      thread: null,
      events: [{ at: Date.now(), stage: 0, action: 'publish', note, status }],
    }
  }
  function bindReused(ticket, previous) {
    requireValue(ticket.project === previous.project && previous.status === 'done' && previous.thread &&
      ticket.category === previous.category, '无法核对业务对话')
    const claim = update(ticket, { version: ticket.events.length, action:'claim', note:'已核对空闲业务对话。' })
    claim.threadRootId = previous.threadRootId ?? previous.id
    claim.reusedFromId = previous.id
    return update(claim, { version:claim.events.length, action:'bind', thread:previous.thread,
      note:'复用「' + ticket.category + '」对话，上次处理任务 #' + previous.id + '。' })
  }
  function bindShared(ticket, predecessor) {
    requireValue(ticket.predecessorId === predecessor.id && predecessor.status === 'done' &&
      ticket.project === predecessor.project && ticket.threadRootId === (predecessor.threadRootId ?? predecessor.id)
      && predecessor.thread, '无法核对前置任务的对话')
    const claim = update(ticket, { version: ticket.events.length, action: 'claim', note: '已核对前置任务的对话。' })
    return update(claim, { version: claim.events.length, action: 'bind', thread: predecessor.thread,
      note: '沿用前置任务 #' + predecessor.id + ' 的对话，开始处理本任务。' })
  }
  function ahead(ticket, tickets) {
    if (!ticket.threadRootId || ticket.status !== 'queued') return
    return tickets.find(other => other.threadRootId === ticket.threadRootId && other.id !== ticket.id &&
      !['done', 'waiting'].includes(other.status) && (other.status !== 'queued' || other.id < ticket.id))
  }
  // Keep pre-0.2.17 events intact. Never close or archive an unfinished legacy ticket on read.
  function normalize(task) {
    if (!task.category && ['waiting','queued'].includes(task.status))
      task = { ...task, category:category(task.events[0].note) }
    if (task.stage !== 5) return task
    return { ...task, stage: 4, status: task.status === 'done' ? 'done' : 'review' }
  }
  function can(task, action) {
    if (['running', 'waiting'].includes(task.status)) return false
    if (action === 'comment') return task.status !== 'done'
    if (action === 'return')
      return task.status !== 'done' && task.stage > 0 && task.thread != null
    return actions[task.status].includes(action)
  }
  function update(original, input, author = 'agent') {
    const { action, target, version } = input
    requireValue(version === original.events.length, '记录已更新，请刷新后核对')
    requireValue(can(original, action), '当前状态不允许此操作')
    const t = { ...original }
    const note = clean(input.note)
    t.requiresPlanApproval ??= t.status === 'plan' || planPreference(t.events[0].note)
    if (
      author === 'user' &&
      ((action === 'comment' && t.stage <= 1 && t.status !== 'plan') ||
        (action === 'return' && target <= 1))
    )
      t.requiresPlanApproval = planPreference(note, t.requiresPlanApproval)
    if (input.planApprovalQuote !== undefined) {
      requireValue(
        author === 'agent' && action === 'advance' && t.stage === 1,
        '仅提交设计时可引用方案要求',
      )
      const quote = clean(input.planApprovalQuote)
      requireValue(validPlanQuote(t.events, quote), '请引用用户要求先确认方案的原话')
      t.requiresPlanApproval = true
    }
    const planning = t.mode === 'planning'
    const submitting = planning && action === 'advance' && t.stage === 1 && author === 'agent'
    requireValue(input.plan === undefined || submitting, '仅项目规划对话提交设计时可附计划')
    if (planning) {
      t.requiresPlanApproval = true
      if (submitting) {
        t.plan = orderedPlan(input.plan)
        t.design = note
      }
      if (action === 'return' || (action === 'comment' && author === 'user' && t.status === 'plan')) {
        t.status = 'active'
        delete t.plan
        delete t.design
      }
    }
    switch (action) {
      case 'claim':
        t.status = 'claiming'
        break
      case 'bind':
        t.thread = clean(input.thread, 200)
        t.status = 'active'
        break
      case 'block':
        t.status = 'blocked'
        break
      case 'resume':
        t.status = 'active'
        break
      case 'return':
        requireValue(Number.isInteger(target) && target >= 0 && target < t.stage, '只能退回之前的阶段')
        t.stage = target
        t.status = 'active'
        break
      case 'advance':
        if (t.stage === 1 && t.requiresPlanApproval) t.status = 'plan'
        else {
          t.stage++
          if (t.stage === 4) t.status = 'review'
        }
        break
      case 'approve':
        requireValue(!planning || (author === 'user' && t.plan?.length), '请在看板确认项目计划')
        t.stage = 2
        t.status = planning ? 'running' : 'active'
        break
      case 'accept':
        t.status = 'done'
        break
    }
    const event = { action, at: Date.now(), stage: t.stage, status: t.status, note }
    if (input.questions !== undefined) {
      requireValue(
        author === 'agent' && t.status === 'blocked' && (action === 'block' || action === 'comment'),
        '仅阻塞或阻塞中的追问可附带问题',
      )
      const questions = input.questions
      requireValue(Array.isArray(questions) && questions.length > 0 && questions.length <= 20, '请提供 1 至 20 个问题')
      event.questions = questions.map((question) => clean(question))
    }
    t.events = [...original.events, event]
    return t
  }
  function createChildren(parent, allocate, getComplexModel) {
    parent.completed = 0
    let complexModel
    parent.plan = parent.plan.map(item => ({ ...item, id: allocate() }))
    return parent.plan.map((item, index) => {
      const { id, code, title, goal, acceptance } = item
      const note = title + '\n目标：' + goal + '\n验收标准：' + acceptance
      const child = create(id, parent.project, note, { title, description: goal })
      if (child.category === '综合' && parent.category) child.category = parent.category
      child.parentId = parent.id
      child.code = code
      child.complexity = parent.complexity
      child.executionModel = parent.executionModel
      if (parent.complexity !== 'complex' && isMajorDatabaseChange(title + '\n' + goal, item)) {
        child.complexity = 'complex'
        complexModel ??= getComplexModel()
        child.executionModel = complexModel
      }
      // The user has approved these tasks. Planner text is not a user preference.
      child.requiresPlanApproval = false
      if (index) child.events[0].status = child.status = 'waiting'
      return child
    })
  }
  function unlock(ticket, note) {
    requireValue(ticket.status === 'waiting', '后续任务状态异常')
    ticket.status = 'queued'
    ticket.events.push({ action: 'unlock', at: Date.now(), stage: 0, status: 'queued', note })
  }
  // Only an accepted child can move the cursor. The plan is immutable after approval.
  function completeChild(parent, child, get) {
    requireValue(parent.status === 'running' && child.status === 'done' &&
      parent.plan[parent.completed]?.id === child.id, '子任务与计划进度不一致')
    parent.completed++
    const item = parent.plan[parent.completed]
    let next
    if (item) {
      next = get(item.id)
      requireValue(next.parentId === parent.id, '后续任务状态异常')
      unlock(next, child.code + ' 已验收，轮到本任务。')
    } else {
      parent.stage = 4
      parent.status = 'done'
    }
    parent.events.push({ action: 'progress', at: Date.now(), stage: parent.stage, status: parent.status,
      note: child.code + ' 已验收。' + (next ? '下一项为 ' + next.code : '全部子任务已验收。') })
    return next
  }
  function modelDefaults(models, previous) {
    const available = (id) => (models.includes(id) ? id : '')
    return {
      dispatch: available('gpt-6-luna'),
      normal: previous ?? available('gpt-6.2-sol'),
      complex: available('gpt-6.3-astra'),
    }
  }
  return { stages, labels, category, candidates, idle, highPressure, bindReused, normalize, create, update, clean, shortText, modelDefaults, validTableCounts, isMajorDatabaseChange, missingReport, deniedReport, isReportBlock,
    createChildren, completeChild, unlock, checkPredecessor, bindShared, ahead, rename }
})()
if (typeof module !== 'undefined') module.exports = Flow
