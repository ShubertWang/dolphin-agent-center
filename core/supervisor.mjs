import { windows, windowsCommand, stopWindows, windowsSnapshot } from './platform.mjs'
import { spawn, execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { request } from 'node:http'
import { discover, launchEnv, projectRoots } from './services.mjs'

const exec = promisify(execFile)
const hour = 3600000
const delays = [3000, 10000, 30000]
export const policies = [4, 24, 48, 168, 0, -1]

export function sanitize(line) {
  return stripVTControlCharacters(line)
    .replace(/(https?:\/\/|[\w+]+:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***@')
    .replace(
      /((?:authorization|cookie|set-cookie|password|passwd|secret|api[-_]?key|token|private[-_]?key)[\w-]*["']?\s*[:=]\s*).*/gi,
      '$1***',
    )
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
    .replace(/[\x00-\x08\x0b-\x1f]/g, '')
    .slice(0, 4096)
}

// Only the dev server's Local banner identifies the app. Proxy, Network and
// Vue DevTools messages can contain valid URLs on the very same port.
export function localAddress(line) {
  const match = /^\s*[➜→-]?\s*Local\s*:\s*(https?:\/\/[^\s\\]+)\s*$/i.exec(line)
  if (!match || line.length >= 4096 || match[1].includes('***')) return
  const url = URL.parse(match[1])
  if (!url || url.username || url.password || !['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname))
    return
  if (/\/__devtools__(?:\/|$)/i.test(url.pathname)) return
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost'
  return { href: url.href, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) }
}

async function listeners() {
  const ports = new Map()
  let group
  try {
    const { stdout } = await exec('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpgn'], {
      timeout: 3000,
    })
    for (const line of stdout.split('\n')) {
      if (line.startsWith('g')) group = +line.slice(1)
      if (line.startsWith('n') && group) ports.set(+line.split(':').at(-1), group)
    }
  } catch (e) {
    if (e.code !== 1 || e.stderr) throw Error('无法核对监听端口，请检查本机 lsof')
  }
  return ports
}

async function usage() {
  const totals = new Map()
  const { stdout } = await exec('/bin/ps', ['-axo', 'pgid=,rss=,%cpu='], { timeout: 3000 })
  for (const line of stdout.trim().split('\n')) {
    const [id, kb, cpu] = line.trim().split(/\s+/).map(Number)
    const total = totals.get(id) || { kb: 0, cpu: 0 }
    total.kb += kb
    total.cpu += cpu
    totals.set(id, total)
  }
  return totals
}

// Any HTTP response (even a route-level 404) proves the request loop is alive.
function responsive(port) {
  return new Promise((resolve) => {
    const req = request({ hostname: 'localhost', port, method: 'HEAD', path: '/', agent: false }, (res) => {
      res.resume()
      resolve(true)
    })
    const timer = setTimeout(() => req.destroy(Error('超时')), 2500)
    req
      .on('close', () => clearTimeout(timer))
      .on('error', () => resolve(false))
      .end()
  })
}

function groupSignal(pid, signal) {
  if (windows || !(pid > 1)) return false
  try {
    process.kill(-pid, signal)
    return true
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return false
  }
}

export class Supervisor {
  constructor(dir, roots = projectRoots, clock = Date.now) {
    this.roots = roots
    this.clock = clock
    this.items = new Map()
    this.db = new DatabaseSync(join(dir, 'runtime.sqlite'))
    this.db.exec(
      'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;' +
        'CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,data TEXT);' +
        'CREATE TABLE IF NOT EXISTS output(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT,at INTEGER,kind TEXT,line TEXT);' +
        'CREATE INDEX IF NOT EXISTS by_service ON output(id,seq);',
    )
    this.insert = this.db.prepare('INSERT INTO output(id,at,kind,line) VALUES(?,?,?,?)')
    this.db.prepare('DELETE FROM output WHERE at<?').run(clock() - 7 * 24 * hour)
    this.ports = new Map()
  }
  get(key) {
    return JSON.parse(this.db.prepare('SELECT data FROM settings WHERE id=?').get(key)?.data || '{}')
  }
  save(key, data) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, JSON.stringify(data))
  }
  catalog() {
    const specs = discover(this.roots())
    for (const s of this.items.values()) s.removed = true
    for (const spec of specs) {
      let s = this.items.get(spec.id)
      if (!s) {
        s = { state: 'stopped', attempts: [], writes: 0, config: this.get(spec.id) }
        if (s.config.failure) Object.assign(s, { state: 'failed', error: s.config.failure })
        this.items.set(spec.id, s)
      }
      Object.assign(s, spec, { removed: false })
      s.script = s.scriptsAvailable.includes(s.config.script) ? s.config.script : s.scriptsAvailable[0]
      s.port = s.config.port || spec.port
      s.hours = this.get('project:' + s.project).hours ?? 4
      s.verified = s.config.verified === s.fingerprint
      s.review =
        s.backend || s.service === '.' || !spec.standard.includes(s.script) || s.config.verified != null
      if (!s.trimmed || this.clock() - s.trimmed > hour) {
        this.trim(s)
        s.trimmed = this.clock()
      }
    }
    for (const s of this.items.values()) if (s.removed && !s.child && !s.retry) this.items.delete(s.id)
    this.scanned = this.clock()
  }
  trim(s) {
    this.db
      .prepare(
        'DELETE FROM output WHERE id=? AND (at<? OR seq <= ' +
          '(SELECT seq FROM output WHERE id=? ORDER BY seq DESC LIMIT 1 OFFSET 10000))',
      )
      .run(s.id, this.clock() - (s.backend ? 7 : 2) * 24 * hour, s.id)
  }
  log(s, kind, line) {
    const text = sanitize(line)
    try {
      this.insert.run(s.id, this.clock(), kind, text)
      if (++s.writes % 250 === 0) this.trim(s)
    } catch {
      s.error = '无法保存日志，请检查磁盘空间'
    }
    return text
  }
  capture(s, stream, kind) {
    let pending = '',
      privateBlock = false
    const write = (line) => {
      if (/-----BEGIN .*PRIVATE KEY/.test(line)) privateBlock = true
      if (!privateBlock && line) {
        const clean = this.log(s, kind, line)
        if (!s.backend) {
          const url = localAddress(clean)
          const port = s.listening || s.port
          if (url && (!port || url.port === port)) s.localUrl = url
        }
        const text = stripVTControlCharacters(line)
        if (/Found [1-9]\d* errors?\.|Failed to compile/i.test(text)) {
          s.compilationFailed = true
          s.error = '编译失败，等待代码修复后重新编译'
        }
        if (/Found 0 errors?|Compiled successfully|compiled with [0-9]+ warnings?/i.test(text)) {
          if (s.compilationFailed) s.startedCheck = this.clock()
          s.compilationFailed = false
        }
        // Accept both "GET /path" and Dolphin's "GET | 200 | 8 ms | /path". HEAD probes stay idle.
        const request = /\b(?:GET|POST|PUT|PATCH|DELETE)\s+(?:\|\s*\d{3}\s*\|\s*[\d.]+\s*ms\s*\|\s*)?(\/\S*)/.exec(text)
        if (request && !/health|heartbeat|poll/i.test(request[1])) this.touch(s)
      }
      if (/-----END .*PRIVATE KEY/.test(line)) privateBlock = false
    }
    if (!windows) stream.setEncoding('utf8')
    let bytes = Buffer.alloc(0)
    const decode = data => {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(data) }
      catch { return new TextDecoder('gbk').decode(data) }
    }
    stream.on('data', (chunk) => {
      if (windows) {
        bytes = Buffer.concat([bytes, chunk])
        let i = Math.max(bytes.lastIndexOf(10), bytes.lastIndexOf(13)) + 1
        if (!i && bytes.length < 32768) return
        if (!i) i = bytes.length
        chunk = decode(bytes.subarray(0, i))
        bytes = bytes.subarray(i)
      }
      const lines = (pending + chunk).split(/[\r\n]/)
      pending = lines.pop().slice(0, 8192)
      for (const line of lines) write(line)
    })
    stream.on('end', () => write(pending + (bytes.length ? decode(bytes) : '')))
  }
  touch(s) {
    for (const item of this.items.values()) if (item.project === s.project) item.active = this.clock()
  }
  snapshot(s) {
    const port = s.listening || s.port
    const external = !s.child && s.port && this.ports.has(s.port)
    return {
      instance: s.id,
      project: s.project,
      name: s.name,
      service: s.service,
      label: s.label,
      script: s.script,
      scripts: s.scriptsAvailable,
      manager: s.manager,
      port,
      accessUrl: s.state === 'running' ? s.accessUrl : undefined,
      configuredPort: s.config.port || 0,
      hours: s.hours,
      autoRecover: s.config.autoRecover !== false,
      verified: s.verified,
      review: s.review,
      sync: s.sync,
      production: s.production,
      removed: s.removed,
      manual: !!s.config.manual,
      state: s.pending ? 'starting' : external && s.state === 'stopped' ? 'external' : s.state,
      error: s.error,
      pid: s.child?.pid,
      started: s.child && s.started,
      active: s.active,
      ...s.usage,
    }
  }
  fail(s, reason) {
    s.error = reason
    s.state = 'failed'
    s.config.failure = sanitize(reason)
    this.save(s.id, s.config)
    this.log(s, 'event', reason)
  }
  recover(s, reason) {
    const now = this.clock()
    if (s.ready) s.attempts = s.attempts.filter((t) => now - t < 300000)
    if (s.removed || s.config.manual || s.config.autoRecover === false) return this.fail(s, reason)
    if (s.attempts.length >= delays.length) return this.fail(s, reason + '，已重试 3 次，自动恢复已暂停')
    const delay = delays[s.attempts.length]
    s.attempts.push(now)
    s.state = 'recovering'
    s.error = reason
    this.log(s, 'event', reason + '，' + delay / 1000 + ' 秒后自动重启')
    s.retry = setTimeout(() => {
      s.retry = null
      this.start(s, 'recover').catch((e) => this.fail(s, e.message))
    }, delay)
  }
  async start(s, mode) {
    if (s.child || s.retry || s.pending) return
    if (mode === 'ensure' && (s.config.manual || s.hours === -1 || s.state === 'failed'))
      throw Error('自动启动已暂停，请在运行中心检查后手动启动')
    const token = (s.pending = {})
    try {
      this.ports = windows ? (await windowsSnapshot(this.items.values())).ports : await listeners()
      if (s.pending !== token) return
      this.catalog()
      if (s.removed) throw Error('项目或脚本已移除')
      if (s.production) throw Error('仅支持本地开发环境')
      if (s.review && !s.verified) throw Error('请先核对开发环境、脚本和项目约定')
      if (mode === 'recover' && (s.config.autoRecover === false || s.launched !== s.fingerprint))
        throw Error('启动配置已变化，请重新核对')
      if (
        s.port &&
        [...this.items.values()].some((other) => other !== s && other.child && other.port === s.port)
      )
        throw Error('端口 ' + s.port + ' 已由其他托管服务使用')
      if (s.port && this.ports.has(s.port)) throw Error('端口 ' + s.port + ' 已被占用，未接管外部进程')
      const { file, env } = launchEnv(s.cwd, s.manager)
      if (mode !== 'recover') s.attempts = []
      s.config.manual = false
      delete s.config.failure
      this.save(s.id, s.config)
      if (mode !== 'recover') this.touch(s)
      const command = windows ? windowsCommand(file, s.script) : [file, ['run', s.script]]
      const child = spawn(...command, {
        windowsHide: true,
        windowsVerbatimArguments: windows,
        cwd: s.cwd,
        env,
        detached: !windows,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      Object.assign(s, {
        child,
        localUrl: undefined,
        accessUrl: undefined,
        started: this.clock(),
        startedCheck: this.clock(),
        compilationFailed: false,
        ready: false,
        state: 'starting',
        error: '',
        launched: s.fingerprint,
        misses: 0,
      })
      this.log(
        s,
        'event',
        (mode === 'recover' ? '自动恢复' : mode === 'ensure' ? '按需启动' : '启动') +
          ' · ' +
          s.manager +
          ' run ' +
          s.script,
      )
      this.capture(s, child.stdout, 'stdout')
      this.capture(s, child.stderr, 'stderr')
      child.on('error', (e) => {
        s.error = e.message
      })
      child.once('exit', () => {
        // The package manager may exit before its watcher closes its pipes.
        if (s.child === child && !s.stopping) this.terminate(s, 'recover')
      })
      child.once('close', (code, signal) => {
        if (s.child !== child) return
        clearTimeout(s.kill)
        groupSignal(child.pid, 'SIGKILL')
        const intent = s.stopping
        const reason = s.error || '服务退出 · ' + (signal || code)
        if (this.ports.get(s.listening) === child.pid) this.ports.delete(s.listening)
        Object.assign(s, { child: null, listening: 0, usage: null, stopping: null, state: 'stopped' })
        this.log(s, 'event', intent === 'stop' ? '服务已停止' : reason)
        if (intent === 'restart') this.start(s, 'start').catch((e) => this.fail(s, e.message))
        else if (intent !== 'stop') this.recover(s, reason)
      })
    } finally {
      if (s.pending === token) s.pending = null
    }
  }
  terminate(s, intent) {
    clearTimeout(s.retry)
    s.retry = s.pending = null
    if (!s.child) {
      s.state = 'stopped'
      return
    }
    s.stopping = intent
    s.state = 'stopping'
    const pid = s.child.pid
    if (windows) {
      try { stopWindows(s.child) }
      catch {
        s.stopping = null
        s.state = 'failed'
        s.error = '未能停止托管进程，请检查 Windows 权限'
        this.log(s, 'event', s.error)
      }
      return
    }
    groupSignal(pid, 'SIGTERM')
    clearTimeout(s.kill)
    s.kill = setTimeout(() => {
      if (s.child?.pid === pid) groupSignal(pid, 'SIGKILL')
    }, 4000)
  }
  async tick() {
    if (this.checking) return
    this.checking = true
    try {
      const snapshot = windows && await windowsSnapshot(this.items.values())
      this.ports = windows ? snapshot.ports : await listeners()
      this.checked = this.clock()
      if (!this.running()) return
      const stats = windows ? snapshot.usage : await usage()
      await Promise.all(
        [...this.items.values()].map(async (s) => {
          const child = s.child
          if (!child || s.stopping || !child.pid) return
          if (s.hours > 0 && this.clock() - s.active >= s.hours * hour) {
            this.log(s, 'event', '项目空闲 ' + s.hours + ' 小时，自动停止')
            return this.terminate(s, 'stop')
          }
          s.usage = stats.get(child.pid)
          const ports = [...this.ports].filter(([p, g]) => g === child.pid && p !== 9229).map(([p]) => p)
          // On auto-detection prefer the advertised listener over e.g. a separate HMR socket.
          const port = s.port ? ports.find((p) => p === s.port) : ports.find((p) => p === s.localUrl?.port) || ports[0]
          const ok = port && (await responsive(port))
          if (s.child !== child || s.stopping) return
          if (s.compilationFailed) {
            s.state = 'failed'
            s.misses = 0
            return
          }
          if (ok) {
            s.ready = true
            s.listening = port
            s.state = 'running'
            if (!s.backend) {
              const url = s.localUrl?.port === port ? s.localUrl.href : 'http://localhost:' + port + '/'
              if (url !== s.accessUrl) this.log(s, 'event', '访问地址 ' + url)
              s.accessUrl = url
            }
            s.misses = 0
            s.error = ''
          } else if (this.clock() - s.startedCheck > 90000 || s.listening) {
            s.state = 'recovering'
            if (++s.misses >= 6) {
              s.error = '连续健康检查失败'
              if (s.config.autoRecover !== false) this.terminate(s, 'recover')
              else s.state = 'failed'
            }
          }
        }),
      )
    } finally {
      this.checking = false
    }
  }
  running() {
    return [...this.items.values()].some((s) => s.child || s.retry || s.pending)
  }
  async handle(name, a = {}) {
    if (name === 'list_services') {
      if (!this.scanned || a.refresh || this.clock() - this.scanned > 30000) this.catalog()
      if (a.refresh || !this.checked || this.clock() - this.checked > 15000) await this.tick()
      return {
        services: [...this.items.values()]
          .filter((s) => !a.project || s.project === a.project)
          .map((s) => this.snapshot(s)),
      }
    }
    if (!this.scanned || name === 'configure_service' || name === 'ensure_services') this.catalog()
    const found = [...this.items.values()].filter(
      (s) => s.project === a.project && s.service === a.service && (!a.instance || a.instance === s.id),
    )
    if (found.length !== 1) throw Error('未唯一匹配项目服务，请刷新运行中心')
    const s = found[0]
    if (name === 'get_service_logs') {
      if (a.touch === true) this.touch(s)
      const lines = this.db
        .prepare(
          'SELECT seq,at,kind,line FROM output WHERE id=? AND seq>? AND (?=0 OR kind=? ) ORDER BY seq DESC LIMIT ?',
        )
        .all(s.id, Number.isSafeInteger(a.after) ? a.after : 0, a.events ? 1 : 0, 'event', a.events ? 150 : 400)
        .reverse()
      return { lines, service: this.snapshot(s) }
    }
    if (name === 'configure_service') {
      if (s.removed) throw Error('服务已移除')
      if (a.hours != null) {
        if (!policies.includes(a.hours)) throw Error('无效的回收策略')
      }
      const config = { ...s.config }
      if (a.script != null || a.port != null) {
        if (!s.scriptsAvailable.includes(a.script) || !Number.isInteger(a.port) || a.port < 0 || a.port > 65535)
          throw Error('请选择已识别的脚本和有效端口')
        if (s.child || s.retry || s.pending) throw Error('修改启动参数前请先停止服务')
        Object.assign(config, { script: a.script, port: a.port, verified: '' })
      }
      if (typeof a.autoRecover === 'boolean') config.autoRecover = a.autoRecover
      if (a.verified === true && !s.production) config.verified = s.fingerprint
      if (a.verified === false) delete config.verified
      if (a.hours != null) this.save('project:' + s.project, { hours: a.hours })
      this.save(s.id, config)
      s.config = config
      this.catalog()
      this.log(s, 'event', '已更新运行设置')
    } else if (name === 'stop_service') {
      s.config.manual = true
      delete s.config.failure
      this.save(s.id, s.config)
      s.error = ''
      this.log(s, 'event', '手动停止，暂停按需启动')
      this.terminate(s, 'stop')
    } else if (['ensure_services', 'start_service', 'restart_service'].includes(name)) {
      if (s.stopping) throw Error('正在停止，请等待完成')
      if (name === 'restart_service' && !s.child && !s.retry) throw Error('服务未托管或已停止，请使用启动')
      if (name === 'restart_service' && s.child) {
        this.catalog()
        if (s.removed || s.production || (s.review && !s.verified)) throw Error('请核对配置后再重启')
        this.log(s, 'event', '请求重启')
        this.terminate(s, 'restart')
      } else {
        this.touch(s)
        if (name !== 'ensure_services' && s.retry) this.terminate(s, 'stop')
        await this.start(s, name === 'ensure_services' ? 'ensure' : 'start')
      }
    } else throw Error('未知运行操作')
    return { service: this.snapshot(s) }
  }
}
