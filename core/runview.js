'use strict'
function runtimeView({ $, demo, call, esc, destination, projects, taskProjects, diagnose }) {
  const header = document.querySelector('header')
  const main = document.querySelector('main')
  const tabs = document.createElement('div')
  tabs.id = 'workspaces'
  tabs.innerHTML = `
    <button id="tasksTab" aria-pressed="true"><svg viewBox="0 0 20 20"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M7 3v14m6-14v14"/></svg>任务看板</button>
    <button id="runTab" aria-pressed="false"><svg viewBox="0 0 20 20"><path d="M1 10h4l3-7 4 14 3-7h4"/></svg>运行中心<span id="runCount" hidden></span></button>`
  header.querySelector('.spacer').before(tabs)
  $('destination').insertAdjacentHTML('afterend', '<div id="serviceStrip" hidden></div>')
  main.insertAdjacentHTML(
    'afterend',
    `
    <div id="runtimePage" hidden>
      <div id="runSidebar">
        <div class="runGroupTitle">
          <h2>项目服务</h2>
          <button class="primary" id="launchProject" aria-haspopup="dialog"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>启动项目</button>
          <button id="scanServices" title="重新识别服务" aria-label="重新识别服务"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13.5 6a5.75 5.75 0 1 0 .05 3.8M13.5 2.5V6H10"/></svg></button>
        </div>
        <div class="runFilters"><input id="runSearch" type="search" placeholder="搜索项目、服务或端口" aria-label="搜索项目、服务或端口">
          <select id="runFilter" aria-label="运行状态"><option value="">全部</option><option value="live">运行中</option><option value="failed">异常</option><option value="stopped">已停止</option></select></div>
        <div id="runTree"></div><span id="runSummary"></span>
      </div>
      <div id="runWorkspace">
        <div id="runGroup"></div>
        <div id="runEmpty" hidden>暂无运行中的工程。点击「启动项目」选择项目和工程。</div>
      </div>
    </div>
    <div id="runDock" hidden>
      <div id="dockGrip" role="separator" tabindex="0" aria-label="调整控制台高度" aria-orientation="horizontal"></div>
    </div>
    <div id="runConsole" hidden>
      <div id="runHead"></div>
      <div id="runProblem" role="status"></div>
      <div class="runTools">
        <button id="outputTab" aria-pressed="true">控制台</button><button id="eventsTab" aria-pressed="false">运行记录</button>
        <input type="search" id="logSearch" aria-label="搜索日志" placeholder="搜索日志">
        <button id="errorLines" aria-pressed="false">只看错误</button>
        <button id="pauseLogs">暂停</button><button id="copyLogs">复制</button><button id="saveLogs" title="导出当前显示的日志">导出</button><button id="clearLogs">清屏</button>
      </div>
      <div id="logSurface"><div id="logBody" tabindex="0" aria-label="命令行输出"></div>
        <button id="followLogs" hidden>↓ 最新输出</button>
      </div>
      <div id="logFoot"><span id="logStats"></span><button id="inspectLogs" title="在看板新建排查草稿">发起排查 ↗</button></div>
    </div>
    <dialog id="launchDialog" aria-labelledby="launchTitle">
      <div class="launchBar"><h2 id="launchTitle">启动项目</h2><button id="cancelLaunch" aria-label="关闭启动项目">✕</button></div>
      <div id="projectStep">
        <label for="launchSearch">选择项目</label>
        <input type="search" id="launchSearch" placeholder="搜索项目名称" autocomplete="off">
        <div id="projectChoices"></div>
      </div>
      <div id="serviceStep" hidden>
        <button id="changeProject">‹ 重新选择项目</button>
        <h3 id="launchName"></h3>
        <div class="launchBar"><span>选择要启动的工程</span><button id="selectServices">全选</button></div>
        <div id="serviceChoices"></div>
        <div class="launchBar launchFooter"><span id="launchCount"></span><button id="confirmLaunch" class="primary" disabled>启动所选工程</button></div>
      </div>
      <p id="launchError" role="alert"></p>
    </dialog>
    <dialog id="runDialog" aria-labelledby="runTitle"><form id="runForm">
      <h2 id="runTitle">运行设置</h2><p id="configTarget"></p>
      <label for="runLabel">服务名称 <small id="runLabelHint"></small>
        <input id="runLabel" type="text" maxlength="32" autocomplete="off" aria-describedby="runLabelHint">
      </label>
      <label>项目空闲回收<select id="runHours"><option value="4">4 小时（默认）</option><option value="24">24 小时</option><option value="48">48 小时</option><option value="168">7 天</option><option value="0">永不自动停止</option><option value="-1">仅手动启动</option></select></label>
      <label>启动脚本<select id="runScript"></select></label>
      <label>检测端口<input id="runPort" type="number" min="0" max="65535" placeholder="自动识别"></label>
      <p>端口用于核对监听进程，不修改项目配置。修改启动参数前请先停止服务。</p>
      <label class="runCheck"><input type="checkbox" id="runRecover">异常时自动恢复</label>
      <label class="runCheck"><input type="checkbox" id="runVerified">已核对启动脚本、开发环境和项目约定</label>
      <p id="runCheckNote"></p><p id="runConfigError" role="alert"></p>
      <div class="row"><button id="cancelRun" type="button">取消</button><button class="primary" id="saveRun">保存</button></div>
    </form></dialog>`,
  )
  const status = {
    stopped: '已停止',
    starting: '启动中',
    stopping: '停止中',
    recovering: '恢复中',
    running: '运行中',
    failed: '异常',
    external: '端口已占用',
  }
  const key = (s) => s.instance || JSON.stringify([s.project, s.service])
  const target = (s) => ({ project: s.project, service: s.service, instance: s.instance })
  const live = (s) => ['running', 'starting', 'recovering', 'stopping'].includes(s.state)
  const managedService = (s) => live(s) || !!s.pid
  function activeProjects() {
    const ids = taskProjects()
    for (const s of services) if (managedService(s)) ids.add(s.project)
    return ids
  }
  const dot = (s) => '<i class="runDot ' + s.state + '" title="' + status[s.state] + '"></i>'
  const title = (s) => projects().find((p) => p.project === s.project)?.name || s.name
  const clock = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
  const duration = (time) => {
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000))
    return minutes < 1
      ? '刚刚'
      : (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') + (minutes % 60) + ' 分钟'
  }
  let services = [],
    full = false,
    dock = false,
    directLog = false,
    selected,
    initialized = false
  let failure = '',
    working = false,
    editing,
    revision = 0,
    loading = false
  let lines = [],
    events = false,
    errors = false,
    paused = false,
    follow = true,
    after = 0,
    logToken = 0
  const current = () => services.find((s) => key(s) === selected)
  const closed = new Set()
  const body = $('logBody')
  function patch(el, html) {
    if (el.dataset.rendered === html) return
    el.dataset.rendered = html
    el.innerHTML = html
  }
  function strip() {
    if (dock && current()?.project !== destination()) return show(false)
    const list = services.filter((s) => s.project === destination())
    $('serviceStrip').hidden = !list.length
    patch(
      $('serviceStrip'),
      list
        .map(
          (s) =>
            '<button data-service="' +
            esc(key(s)) +
            '" title="' +
            esc(s.label + ' · ' + status[s.state] + ' · 查看日志') +
            '">' +
            dot(s) +
            esc(s.label) +
            '</button>',
        )
        .join(''),
    )
  }
  function tree() {
    const ids = activeProjects()
    const search = $('runSearch').value.trim().toLowerCase()
    const filter = $('runFilter').value
    const list = services.filter(
      (s) =>
        ids.has(s.project) &&
        (!filter || (filter === 'live' ? live(s) : s.state === filter)) &&
        [title(s), s.service, s.label, s.port || ''].join(' ').toLowerCase().includes(search),
    )
    const groups = Map.groupBy(list, (s) => s.project)
    let html = ''
    const priority = (items) => (items.some((s) => s.state === 'failed') ? 0 : items.some(live) ? 1 : 2)
    for (const [id, items] of [...groups].sort((a, b) => priority(a[1]) - priority(b[1]))) {
      const open = !closed.has(id)
      html +=
        '<button class="runBranch" data-branch="' +
        esc(id) +
        '" aria-expanded="' +
        !!open +
        '"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg><b>' +
        esc(title(items[0])) +
        '</b><small>' +
        items.filter(live).length +
        ' / ' +
        items.length +
        '</small></button>'
      if (open) {
        html += '<div class="runChildren">'
        for (const s of items) {
          html +=
            '<button class="runItem" data-service="' +
            esc(key(s)) +
            '" aria-pressed="' +
            (selected === key(s)) +
            '">' +
            dot(s) +
            '<span>' + esc(s.label) + '</span><code>' +
            (s.port ? ':' + s.port : '') +
            '</code><small>' +
            status[s.state] +
            '</small></button>'
        }
        html += '</div>'
      }
    }
    if (!filter && initialized) {
      for (const p of projects()) {
        if (
          ids.has(p.project) &&
          !services.some((s) => s.project === p.project) &&
          p.name.toLowerCase().includes(search)
        )
          html += '<div class="runBranch noServices"><b>' + esc(p.name) + '</b><small>暂无工程</small></div>'
      }
    }
    patch(
      $('runTree'),
      html ||
        '<p>' +
          (failure
            ? esc(failure)
            : !initialized
              ? '正在识别开发服务…'
              : search || filter
                ? '没有匹配的服务'
                : '暂无进行中的任务或运行中的项目') +
          '</p>',
    )
  }
  function render() {
    $('launchProject').disabled = working
    const n = services.filter(live).length
    const ids = activeProjects()
    const failed = services.filter((s) => ids.has(s.project) && s.state === 'failed').length
    const count = $('runCount')
    count.hidden = !initialized && !failure
    count.textContent = failure ? '!' : failed ? failed + ' 异常' : n
    count.className =
      failed || failure
        ? 'failed'
        : services.some((s) => s.state === 'recovering')
          ? 'recovering'
          : n
            ? 'running'
            : ''
    count.title = failure || n + ' 个运行中'
    $('runSummary').textContent = n + ' 运行中' + (failed ? ' · ' + failed + ' 异常' : '')
    strip()
    if (full) tree()
    const s = current()
    $('runConsole').hidden = !s || !(dock || full)
    $('runEmpty').hidden = !!s
    $('runGroup').hidden = !s
    if (!s || !(dock || full)) return
    const button = (a, label, disabled = false, cls = '') =>
      '<button data-act="' +
      a +
      '" class="' +
      cls +
      '" ' +
      (disabled || working ? 'disabled' : '') +
      '>' +
      label +
      '</button>'
    const managed = managedService(s)
    const url = s.state === 'running' && s.accessUrl
    const open = s.state === 'running' ? button('open', '打开 ↗', demo) : ''
    const unavailable = s.production || s.removed || s.state === 'external'
    const needsReview = s.review && !s.verified
    const start = needsReview
      ? button('settings', '核对配置', unavailable, 'primary')
      : button('start', '启动', unavailable, 'primary')
    const policy = s.hours === 0 ? '常驻' : s.hours === -1 ? '仅手动启动' : '空闲 ' + s.hours + ' 小时后停止'
    patch(
      $('runGroup'),
      '<div><b>' +
        esc(title(s)) +
        '</b><small>' +
        policy +
        '</small></div><div>' +
        button('choose', '选择工程') +
        button('stopAll', '停止项目', !services.some((x) => x.project === s.project && managedService(x))) +
        '</div>',
    )
    patch(
      $('runHead'),
      '<div><strong>' +
        dot(s) +
        (!full ? esc(title(s)) + ' / ' : '') +
        esc(s.label) +
        '</strong><span class="stateLabel ' +
        s.state +
        '">' +
        status[s.state] +
        '</span>' +
        (s.port ? '<code>:' + s.port + '</code>' : '') +
        '</div><div>' +
        (url ? '' : open) +
        (managed
          ? button('restart', '重启', s.state === 'stopping' || needsReview || unavailable) +
            button('stop', '停止', s.state === 'stopping', 'runStop')
          : start) +
        button('settings', '设置') +
        (!full ? button('full', '完整查看') + button('close', '收起') : '') +
        '</div>' +
        '<small><code>' +
        esc(s.manager + ' run ' + s.script) +
        '</code>' +
        (s.pid ? ' · PID ' + s.pid + ' · ' + duration(s.started) : s.manual ? ' · 已暂停自动启动' : '') +
        (s.kb ? ' · ' + Math.round(s.kb / 1024) + ' MB · CPU ' + s.cpu.toFixed(1) + '%' : '') +
        (s.active ? ' · 最近活跃 ' + clock(s.active) : '') +
        '</small>' +
        (url
          ? '<div class="runAccess">访问地址<code>' + esc(url) + '</code>' + open + '</div>'
          : ''),
    )
    $('runProblem').textContent =
      failure ||
      s.error ||
      (s.production
        ? '非开发环境，禁止启动'
        : s.removed
          ? '项目或脚本已移除，仅可停止'
          : s.state === 'external'
            ? '端口已有外部进程，未接管进程或日志。'
            : needsReview
              ? '启动前请核对开发环境和项目约定。'
              : '')
  }
  function output() {
    const q = $('logSearch').value.toLowerCase()
    const fragment = document.createDocumentFragment()
    let shown = 0
    for (const l of lines) {
      const error = /\b(error|fatal|failed|exception)\b|错误|异常|失败/i.test(l.line)
      if ((errors && !error) || !l.line.toLowerCase().includes(q)) continue
      const row = document.createElement('div')
      row.className = error ? 'logError' : /warn|警告/i.test(l.line) ? 'logWarn' : l.kind
      const time = document.createElement('time')
      time.textContent = clock(l.at)
      time.title = new Date(l.at).toLocaleString()
      const text = document.createElement('span')
      text.textContent = l.line
      row.append(time, text)
      fragment.append(row)
      shown++
    }
    if (!shown) {
      const p = document.createElement('p')
      p.textContent = lines.length ? '没有匹配的日志' : events ? '暂无启停记录' : '暂无命令行输出'
      fragment.append(p)
    }
    const top = body.scrollTop
    body.replaceChildren(fragment)
    body.scrollTop = follow ? body.scrollHeight : top
    $('logStats').textContent = (paused ? '已暂停' : follow ? '跟随输出' : '浏览历史') + ' · ' + shown + ' 行'
    $('followLogs').hidden = follow
  }
  async function logs(touch = false) {
    const s = current()
    if (!s || (paused && !touch) || (!dock && !full)) return
    const token = ++logToken
    try {
      const response = demo
        ? sampleLogs(s)
        : await call('get_service_logs', { ...target(s), after, events, touch })
      if (token !== logToken || paused || key(s) !== selected) return
      if (!response.lines.length) return
      after = response.lines.at(-1).seq
      lines = lines.concat(response.lines).slice(-1500)
      output()
    } catch (e) {
      if (token === logToken) $('runProblem').textContent = e.message
    }
  }
  function resetLogs() {
    lines = []
    after = 0
    logToken++
    paused = false
    follow = true
    $('pauseLogs').textContent = '暂停'
    output()
  }
  function show(page, id, quick = false) {
    const previous = selected
    // Expanding the board console must never switch to an unrelated project.
    directLog = page && dock && !id && current() && !activeProjects().has(current().project)
    full = page
    dock = !full && quick
    selected = id || selected
    if (full) {
      const ids = activeProjects()
      if (!current() || (!directLog && !ids.has(current().project))) {
        const list = services.filter((s) => ids.has(s.project))
        const next = list.find((s) => s.project === destination()) || list.find(managedService) || list[0]
        selected = next && key(next)
      }
    }
    if (previous !== selected) {
      $('logSearch').value = ''
      errors = false
      $('errorLines').setAttribute('aria-pressed', false)
      resetLogs()
    }
    document.body.classList.toggle('runtime', full)
    $('tasksTab').setAttribute('aria-pressed', !full)
    $('runTab').setAttribute('aria-pressed', full)
    $('runtimePage').hidden = !full
    $('runDock').hidden = !dock
    const host = full ? $('runWorkspace') : $('runDock')
    if ($('runConsole').parentNode !== host) host.append($('runConsole'))
    render()
    if (full || dock) {
      output()
      void logs(true)
    }
  }
  function syncBoard() {
    if (!full) return
    const ids = activeProjects()
    if (current() && ids.has(current().project)) directLog = false
    if (current() ? !directLog && !ids.has(current().project) : services.some((s) => ids.has(s.project)))
      show(true)
    else render()
  }
  async function refresh(scan = false) {
    const id = ++revision
    try {
      const list = demo ? services : (await call('list_services', { refresh: scan })).services
      if (id !== revision) return
      services = list
      initialized = true
      failure = ''
      if (full) syncBoard()
      else if (dock && !current()) show(false)
      else render()
      if (launcher.open && !working) drawLaunch()
    } catch (e) {
      if (id === revision) {
        failure = e.message
        render()
      }
    }
  }
  function settings(s) {
    editing = s
    $('configTarget').textContent = title(s) + ' / ' + s.service
    $('runLabel').value = s.label
    $('runLabel').placeholder = s.defaultLabel || s.label
    $('runLabelHint').textContent = '留空恢复「' + $('runLabel').placeholder + '」'
    $('runHours').value = s.hours
    $('runScript').replaceChildren(...s.scripts.map((v) => new Option(s.manager + ' run ' + v, v)))
    $('runScript').value = s.script
    $('runPort').value = s.configuredPort || ''
    $('runScript').disabled = $('runPort').disabled = !!s.pid || live(s)
    $('runRecover').checked = s.autoRecover
    $('runVerified').checked = !!s.verified
    reviewNote()
    $('runConfigError').textContent = ''
    $('runDialog').showModal()
  }
  async function change(s, action, extra = {}) {
    if (!demo) return call(action + '_service', { ...target(s), ...extra })
    if (action === 'configure') {
      if (extra.hours != null) for (const x of services) if (x.project === s.project) x.hours = extra.hours
      if (extra.label === '') extra.label = s.defaultLabel
      Object.assign(s, extra)
    } else {
      s.state = action === 'stop' ? 'stopped' : 'running'
      s.pid = action === 'stop' ? null : 4218
      s.error = ''
      s.started = Date.now()
      s.manual = action === 'stop'
      s.history.push({
        kind: 'event',
        line: '演示 · ' + status[s.state],
        at: Date.now(),
        seq: s.history.length + 1,
      })
    }
  }
  $('runForm').onsubmit = async (e) => {
    e.preventDefault()
    const s = editing
    const label = $('runLabel').value.trim()
    const hours = Number($('runHours').value)
    const autoRecover = $('runRecover').checked
    const verified = $('runVerified').checked
    const script = $('runScript').value
    const port = Number($('runPort').value)
    const changed = script !== s.script || port !== (s.configuredPort || 0)
    $('saveRun').disabled = true
    try {
      const extra = {}
      if (label !== s.label) extra.label = label
      if (hours !== s.hours) extra.hours = hours
      if (autoRecover !== s.autoRecover) extra.autoRecover = autoRecover
      if (changed) Object.assign(extra, { script, port })
      if (changed || verified !== s.verified) extra.verified = verified
      if (Object.keys(extra).length) {
        const result = await change(s, 'configure', extra)
        if (!demo && extra.label !== undefined && !result?.service?.defaultLabel)
          throw Error('当前插件尚未加载改名功能，请重新打开智能体中心后再试')
      }
      $('runDialog').close()
      await refresh()
    } catch (e) {
      $('runConfigError').textContent = e.message
    } finally {
      $('saveRun').disabled = false
    }
  }
  $('cancelRun').onclick = () => $('runDialog').close()
  function reviewNote() {
    const note = $('runCheckNote')
    if (editing.production) {
      note.textContent = '仅支持本地开发环境，当前配置无法启动。'
      return
    }
    const risk = editing.sync ? '已启用数据库同步或初始化。' : ''
    if ($('runVerified').checked) {
      note.textContent = risk + '配置不变时可直接启动，无需重复核对。'
    } else if (editing.review || editing.sync) {
      note.textContent = editing.sync
        ? risk + '请先核对开发库，也可交给智能体核对并保存。'
        : '首次启动或配置变更后，可由智能体核对并保存。'
    } else {
      note.textContent = '只运行本机开发脚本。'
    }
  }
  $('runVerified').onchange = reviewNote
  $('runScript').onchange = $('runPort').oninput = () => {
    $('runVerified').checked = false
    reviewNote()
  }
  const launcher = $('launchDialog')
  let launchId
  const picked = new Set()
  const candidates = () => services.filter((s) => s.project === launchId && !s.removed)
  function blocked(s) {
    if (managedService(s)) return status[s.state]
    if (s.production) return '非开发环境'
    if (s.state === 'external') return status.external
    if (s.review && !s.verified) return '待核对'
    return ''
  }
  function launch(id) {
    if (working) return
    launchId = id
    picked.clear()
    $('launchError').textContent = ''
    $('launchSearch').value = ''
    drawLaunch()
    launcher.showModal()
    if (!id) $('launchSearch').focus()
    void refresh(true)
  }
  function selection() {
    const eligible = candidates().filter((s) => !blocked(s))
    for (const id of picked) if (!eligible.some((s) => key(s) === id)) picked.delete(id)
    for (const box of $('serviceChoices').querySelectorAll('input')) box.checked = picked.has(box.value)
    $('selectServices').disabled = !eligible.length || working
    $('selectServices').textContent = eligible.length && picked.size === eligible.length ? '取消全选' : '全选'
    $('launchCount').textContent = '已选 ' + picked.size + ' 个工程'
    $('confirmLaunch').disabled = !picked.size || working
    $('confirmLaunch').textContent = working ? '正在启动…' : '启动所选工程'
  }
  function drawLaunch() {
    $('projectStep').hidden = !!launchId
    $('serviceStep').hidden = !launchId
    if (!launchId) {
      const search = $('launchSearch').value.trim().toLowerCase()
      const groups = Map.groupBy(
        services.filter((s) => !s.removed),
        (s) => s.project,
      )
      const rows = []
      for (const [id, items] of groups) {
        const label = title(items[0])
        if (!label.toLowerCase().includes(search)) continue
        const n = items.filter(managedService).length
        rows.push(
          '<button data-launch="' +
            esc(id) +
            '"><b>' +
            esc(label) +
            '</b><small>' +
            (n ? n + ' 运行中 · ' : '') +
            items.length +
            ' 个工程</small><span>›</span></button>',
        )
      }
      patch(
        $('projectChoices'),
        rows.join('') ||
          '<p>' +
            (failure
              ? esc(failure)
              : !initialized
                ? '正在读取项目…'
                : search
                  ? '没有匹配的项目'
                  : '未识别到开发工程，请检查项目启动脚本。') +
            '</p>',
      )
      return
    }
    const items = candidates()
    $('launchName').textContent = items.length ? title(items[0]) : '项目不可用'
    patch(
      $('serviceChoices'),
      items
        .map((s) => {
          const reason = blocked(s)
          const action =
            reason === '待核对'
              ? '<button data-review="' + esc(key(s)) + '">核对配置</button>'
              : '<small>' + esc(reason || (s.manual ? '手动停止' : status[s.state])) + '</small>'
          return (
            '<div class="launchOption"><label><input type="checkbox" value="' +
            esc(key(s)) +
            '" ' +
            (reason || working ? 'disabled' : '') +
            '><span><b>' +
            esc(s.label) +
            '</b> <code>' +
            (s.port ? ':' + s.port : '') +
            '</code><small>' +
            esc(s.service + ' · ' + s.manager + ' run ' + s.script) +
            '</small></span></label>' +
            action +
            '</div>'
          )
        })
        .join('') || '<p>未找到工程，请重新选择项目。</p>',
    )
    selection()
  }
  $('launchProject').onclick = () => launch()
  $('cancelLaunch').onclick = () => launcher.close()
  launcher.oncancel = (e) => {
    if (working) e.preventDefault()
  }
  $('launchSearch').oninput = drawLaunch
  $('projectChoices').onclick = (e) => {
    const id = e.target.closest('button')?.dataset.launch
    if (!id) return
    launchId = id
    drawLaunch()
    $('serviceChoices').querySelector('input:enabled,button')?.focus()
  }
  $('changeProject').onclick = () => {
    launchId = undefined
    picked.clear()
    $('launchError').textContent = ''
    drawLaunch()
    $('launchSearch').focus()
  }
  $('serviceChoices').onclick = (e) => {
    const id = e.target.closest('button')?.dataset.review
    const s = candidates().find((s) => key(s) === id)
    if (s && !working) settings(s)
  }
  $('serviceChoices').onchange = (e) => {
    if (e.target.checked) picked.add(e.target.value)
    else picked.delete(e.target.value)
    selection()
  }
  $('selectServices').onclick = () => {
    const available = candidates().filter((s) => !blocked(s))
    if (picked.size === available.length) picked.clear()
    else for (const s of available) picked.add(key(s))
    selection()
  }
  $('confirmLaunch').onclick = async () => {
    if (working) return
    const list = candidates().filter((s) => picked.has(key(s)) && !blocked(s))
    if (!list.length) return
    working = true
    $('changeProject').disabled = $('cancelLaunch').disabled = true
    $('launchError').textContent = ''
    drawLaunch()
    const errors = []
    let first
    try {
      for (const item of list) {
        try {
          await change(item, 'start')
          picked.delete(key(item))
          first ||= key(item)
        } catch (e) {
          errors.push(item.label + ' · ' + e.message)
        }
      }
      await refresh(true)
      if (first) {
        $('runFilter').value = ''
        $('runSearch').value = ''
        closed.delete(launchId)
        show(true, first)
        $('runTree').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
      }
      if (failure) errors.push(failure)
      if (!errors.length) launcher.close()
      else $('launchError').textContent = errors.join('；')
    } finally {
      working = false
      $('changeProject').disabled = $('cancelLaunch').disabled = false
      render()
      if (launcher.open) drawLaunch()
    }
  }
  async function act(e) {
    const action = e.target.closest('button')?.dataset.act
    const s = current()
    if (!s || !action || working) return
    if (action === 'choose') return launch(s.project)
    if (action === 'settings') return settings(s)
    if (action === 'full') return show(true)
    if (action === 'close') return show(false)
    working = true
    render()
    try {
      let note = ''
      if (action === 'stopAll') {
        const skipped = []
        for (const item of services.filter((x) => x.project === s.project && managedService(x))) {
          try {
            await change(item, 'stop')
          } catch (e) {
            skipped.push(item.label + ' ' + e.message)
          }
        }
        note = skipped.join(' · ')
      } else await change(s, action)
      await refresh()
      void logs(action === 'open' && key(s) === selected)
      if (note) failure = note
    } catch (e) {
      failure = e.message
    } finally {
      working = false
      render()
    }
  }
  $('runGroup').onclick = $('runHead').onclick = act
  $('runTree').onclick = (e) => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.service) return show(true, b.dataset.service)
    const id = b.dataset.branch
    if (closed.has(id)) closed.delete(id)
    else closed.add(id)
    tree()
  }
  $('serviceStrip').onclick = (e) => {
    const id = e.target.closest('button')?.dataset.service
    if (id) show(false, id, !dock || id !== selected)
  }
  $('tasksTab').onclick = () => show(false)
  $('runTab').onclick = () => {
    show(true)
    void refresh(true)
  }
  $('scanServices').onclick = () => refresh(true)
  $('runSearch').oninput = $('runFilter').onchange = () => {
    closed.clear()
    tree()
  }
  $('logSearch').oninput = output
  $('errorLines').onclick = () => {
    errors = !errors
    $('errorLines').setAttribute('aria-pressed', errors)
    output()
  }
  $('outputTab').onclick = $('eventsTab').onclick = (e) => {
    events = e.target.id === 'eventsTab'
    $('eventsTab').setAttribute('aria-pressed', events)
    $('outputTab').setAttribute('aria-pressed', !events)
    resetLogs()
    void logs(true)
  }
  $('clearLogs').onclick = () => {
    lines = []
    output()
  }
  $('pauseLogs').onclick = () => {
    paused = !paused
    $('pauseLogs').textContent = paused ? '继续' : '暂停'
    if (!paused) void logs(true)
    output()
  }
  $('saveLogs').onclick = () => {
    const link = document.createElement('a')
    link.download = current().label + '-' + new Date().toISOString().slice(0, 10) + '.log'
    link.href = URL.createObjectURL(new Blob([body.innerText], { type: 'text/plain;charset=utf-8' }))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  $('copyLogs').onclick = async () => {
    try {
      await navigator.clipboard.writeText(body.innerText)
      $('logStats').textContent = '已复制当前输出'
    } catch {
      $('logStats').textContent = '无法使用剪贴板，请选中日志手动复制'
    }
  }
  $('inspectLogs').onclick = () => {
    const s = current()
    if (!s) return
    try {
      diagnose(s)
      show(false)
    } catch (e) {
      $('runProblem').textContent = e.message
    }
  }
  body.onscroll = () => {
    follow = body.scrollTop + body.clientHeight >= body.scrollHeight - 4
    $('followLogs').hidden = follow
  }
  $('followLogs').onclick = () => {
    follow = true
    output()
  }
  const grip = $('dockGrip')
  function resize(height) {
    $('runDock').style.height = Math.max(150, Math.min(innerHeight * 0.58, height)) + 'px'
  }
  grip.onpointerdown = (e) => grip.setPointerCapture(e.pointerId)
  grip.onpointermove = (e) => {
    if (grip.hasPointerCapture(e.pointerId)) resize($('runDock').getBoundingClientRect().bottom - e.clientY)
  }
  grip.onkeydown = (e) => {
    if (['ArrowUp', 'ArrowDown'].includes(e.key))
      resize($('runDock').offsetHeight + (e.key === 'ArrowUp' ? 24 : -24))
  }
  function samples() {
    return projects()
      .slice(0, 4)
      .flatMap(({ project, name }, i) =>
        ['server', 'web-manager', 'web-portal'].map((service, j) => {
          const state = i === 1 && j === 0 ? 'failed' : i >= 2 || j === 2 ? 'stopped' : 'running'
          const script = service.replace('web-', '')
          const port = 3000 + i * 100 + j
          const accessUrl = j ? 'http://localhost:' + port + '/' + script + '/' : undefined
          const started = Date.now() - 3720000
          const output =
            state === 'stopped'
              ? []
              : [
                  '$ pnpm run ' + script,
                  '正在加载开发配置…',
                  ...(state === 'failed'
                    ? ['ERROR  数据库连接超时', '连续恢复失败，已暂停自动重启']
                    : [
                        'INFO   编译完成，未发现问题',
                        accessUrl ? '  ➜  Local:   ' + accessUrl : 'INFO   Listening on http://localhost:' + port,
                        'GET    /api/session        200   22 ms',
                        'GET    /api/visitors       200   61 ms',
                        'WARN   查询耗时 1.4 s',
                        'POST   /api/visitors       201   48 ms',
                      ]),
                ]
          const defaultLabel = ['Server', '管理端', '用户端'][j]
          return {
            project,
            name,
            service,
            defaultLabel,
            label: defaultLabel,
            port,
            accessUrl,
            script,
            scripts: [script],
            manager: 'pnpm',
            state,
            hours: 4,
            verified: true,
            autoRecover: true,
            started,
            ...(state === 'running' ? { pid: 4218 + i * 10 + j, kb: 321604, cpu: 1.3 } : {}),
            history: output.map((line, k) => ({
              at: started + 1250 * k,
              kind: k ? 'stdout' : 'event',
              line,
              seq: k + 1,
            })),
          }
        }),
      )
  }
  function sampleLogs(s) {
    return { lines: s.history.filter((l) => l.seq > after && (!events || l.kind === 'event')) }
  }
  return {
    strip,
    syncBoard,
    init() {
      if (demo) services = samples()
      void refresh(true)
      if (!demo) {
        setInterval(async () => {
          if (document.hidden || loading || working) return
          loading = true
          try {
            await refresh()
          } finally {
            loading = false
          }
        }, 5000)
        setInterval(() => {
          if (!document.hidden && (dock || full)) void logs()
        }, 1800)
      }
    },
  }
}
