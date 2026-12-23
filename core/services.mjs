// Resolve only the first workspace root, as in dispatch.mjs. No path or command from RPC.
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'

export const windowsEnv = ['USERPROFILE','SystemRoot','SystemDrive','ComSpec','TEMP','TMP','APPDATA','LOCALAPPDATA',
  'ProgramFiles','ProgramFiles(x86)','ProgramData','PATHEXT','NVM_HOME','NVM_SYMLINK','USERNAME','HOMEDRIVE','HOMEPATH']
const layouts = [
  ['server', 'Server', 'server'],
  ['backend', '后端', 'dev'],
  ['web-manager', '管理端', 'manager'],
  ['web-portal', '用户端', 'portal'],
  ['web-site', '手机端', 'site'],
  ['frontend', '前端', 'dev'],
  ['.', '应用', 'dev'],
]
export function defaultServiceLabel(service) {
  return layouts.find(([dir]) => dir === service)?.[1]
}
const read = (path) => {
  try {
    return statSync(path).size < 1048576 ? readFileSync(path, 'utf8') : ''
  } catch {
    return ''
  }
}
const hash = (input) => createHash('sha256').update(input).digest('hex')
const portNumber = (n) => (Number.isInteger(n) && n > 0 && n <= 65535 ? n : 0)

export function projectRoots(home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    return db
      .prepare(
        'SELECT COALESCE(k.key,p.id) project,p.name,r.path FROM projects p ' +
          'LEFT JOIN project_idempotency_keys k ON k.project_id=p.id JOIN project_roots r ON r.project_id=p.id ' +
          'WHERE r.position=(SELECT MIN(position) FROM project_roots WHERE project_id=p.id) ORDER BY p.position',
      )
      .all()
  } finally {
    db.close()
  }
}

export function discover(roots) {
  const services = []
  for (const { project, name, path } of roots) {
    if (typeof path !== 'string' || !isAbsolute(path)) continue
    let root
    try {
      root = realpathSync(path)
    } catch {
      continue
    }
    for (const [service, label, preferred] of layouts) {
      const cwd = join(root, service)
      const manifest = read(join(cwd, 'package.json'))
      if (!manifest) continue
      try {
        if (realpathSync(cwd) !== cwd || realpathSync(join(cwd, 'package.json')) !== join(cwd, 'package.json'))
          continue
        const { scripts = {}, packageManager } = JSON.parse(manifest)
        const backend = ['server', 'backend'].includes(service)
        const scriptsAvailable = [
          ...new Set([preferred, 'dev', 'serve', 'start:dev', ...(backend ? ['start:debug', 'start'] : [])]),
        ].filter(
          (key) =>
            typeof scripts[key] === 'string' &&
            scripts[key].trim() &&
            !/\b(?:deploy|production|publish|migrate|init|release)\b/i.test(scripts[key]),
        )
        if (!scriptsAvailable.length) continue
        const manager =
          ['pnpm', 'yarn', 'npm'].find((m) => packageManager?.startsWith(m + '@')) ||
          (existsSync(join(cwd, 'pnpm-lock.yaml'))
            ? 'pnpm'
            : existsSync(join(cwd, 'yarn.lock'))
              ? 'yarn'
              : 'npm')
        const files = ['.env', '.env.local', '.env.development', '.env.development.local'].map((f) =>
          read(join(cwd, f)),
        )
        const env = Object.assign({}, ...files.map((file) => parseEnv(file)))
        const port =
          portNumber(Number(env.PORT || env.VITE_PORT)) ||
          portNumber(
            Number(env.VITE_APP_PORT || env.VUE_APP_PORT) +
              Number(env.VITE_APP_DEV_PORT || env.VUE_APP_DEV_PORT || 0),
          ) ||
          portNumber(Number(scripts[scriptsAvailable[0]].match(/--port[= ](\d+)/)?.[1]))
        const standard = scriptsAvailable.filter(
          (key) =>
            /^(?:vite|vue-cli-service serve)(?: --(?:host|open|port)(?:[ =][\w.:-]+)?)*$/.test(
              scripts[key].trim(),
            ) &&
            !scripts['pre' + key] &&
            !scripts['post' + key],
        )
        const id = hash(JSON.stringify([project, cwd, service]))
        const fingerprint = hash(
          JSON.stringify([
            id,
            scripts,
            manager,
            files,
            read(join(root, 'AGENTS.md')),
            read(join(cwd, 'AGENTS.md')),
          ]),
        )
        services.push({
          project,
          name,
          service,
          label,
          cwd,
          id,
          fingerprint,
          manager,
          backend,
          scriptsAvailable,
          standard,
          port,
          production: /^(prod|production|staging)$/i.test(env.NODE_ENV || ''),
          sync: backend && [env.DB_SYNC, env.INIT_DB_DATA].some((v) => /^(true|1)$/i.test(v)),
        })
      } catch {
        /* Invalid or inaccessible manifests are never runnable. */
      }
    }
  }
  return services
}

// The desktop's bundled runtime need not include npm. Use a local Node installation.
export function launchEnv(cwd, manager) {
  if (process.platform === 'win32') {
    const paths = (process.env.PATH || '').split(delimiter).map(p => p.replace(/^"|"$/g, '')).filter(isAbsolute)
    const bin = paths.find(p => existsSync(join(p, manager + '.cmd')))
    if (!bin || !paths.some(p => existsSync(join(p, 'node.exe'))))
      throw Error('请在 PATH 中安装 Node 和 ' + manager + ' 并重启客户端')
    const env = { PATH: paths.join(delimiter), NODE_ENV: 'development', FORCE_COLOR: '1', NoDefaultCurrentDirectoryInExePath: '1' }
    for (const key of windowsEnv) if (process.env[key]) env[key] = process.env[key]
    return { file: join(bin, manager + '.cmd'), env }
  }
  const nvm = join(homedir(), '.nvm', 'versions', 'node')
  const version = read(join(cwd, '.nvmrc')).trim().replace(/^v/, '')
  let versions = []
  try {
    versions = readdirSync(nvm)
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  } catch {}
  const bins = versions.map((v) => join(nvm, v, 'bin'))
  const matches = /^\d+(\.\d+){0,2}$/.test(version)
    ? bins.filter((_, i) => (versions[i] + '.').startsWith('v' + version + '.'))
    : []
  const paths = [
    ...matches,
    ...(process.env.PATH || '').split(delimiter).filter((p) => p.startsWith('/')),
    ...bins,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
  const bin = paths.find((p) => existsSync(join(p, manager)) && existsSync(join(p, 'node')))
  if (!bin) throw Error('未找到本机 ' + manager + ' 和 Node，请检查开发环境')
  const env = { PATH: [bin, ...paths].join(delimiter), NODE_ENV: 'development', FORCE_COLOR: '1' }
  for (const key of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TZ'])
    if (process.env[key]) env[key] = process.env[key]
  return { file: join(bin, manager), env }
}
