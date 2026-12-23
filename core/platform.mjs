import { execFile, execFileSync } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

export const windows = process.platform === 'win32'
const system = name => win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name)
export function openCommand(url, win = windows) {
  if (!/^(?:codex:\/\/threads\/[0-9a-f-]+$|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/)/i.test(url))
    throw Error('不支持的本地地址')
  return win ? [system('rundll32.exe'), ['url.dll,FileProtocolHandler', url]] : ['/usr/bin/open', [url]]
}

export function windowsCommand(file, script) {
  // No project-provided command lines enter cmd. Use only the discovered manager and fixed script keys.
  if (!/^(?:npm|pnpm|yarn)\.cmd$/i.test(win32.basename(file)) || /[%"\r\n]/.test(file) ||
      !/^(dev|serve|start|start:dev|start:debug|server|manager|portal|site)$/.test(script))
    throw Error('不支持的 Windows 启动命令')
  return [system('cmd.exe'), ['/d','/v:off','/s','/c','""' + file + '" run ' + script + '"']]
}

// Map descendants only to live manager processes owned by this supervisor.
// A reused PID cannot own descendants older than its creation time.
export function windowsTree(rows, listeners, roots) {
  const byId = new Map(rows.map(r => [r.pid, r]))
  const usage = new Map(), ports = new Map()
  function group(pid) {
    let r = byId.get(pid)
    const seen = new Set()
    while (r && !seen.has(r.pid)) {
      if (roots.has(r.pid)) return r.pid
      seen.add(r.pid)
      const parent = byId.get(r.parent)
      if (!parent || parent.born > r.born) break
      r = parent
    }
    return 0
  }
  for (const row of rows) {
    const id = group(row.pid)
    if (!id) continue
    const s = usage.get(id) || { kb: 0, cpu: 0 }
    s.kb += row.kb
    s.cpu += row.cpu || 0
    usage.set(id, s)
  }
  for (const { port, pid } of listeners) {
    const owner = group(pid)
    ports.set(port, ports.has(port) && ports.get(port) !== owner ? 0 : owner)
  }
  return { ports, usage }
}

const query = [
  "$ErrorActionPreference='Stop'",
  '$cpu=@{}',
  'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction SilentlyContinue | ForEach-Object {$cpu[[int]$_.IDProcess]=[double]$_.PercentProcessorTime}',
  '$rows=@(Get-CimInstance Win32_Process | ForEach-Object { @{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;born=$_.CreationDate.Ticks/10000;kb=[int]($_.WorkingSetSize/1024);cpu=$cpu[[int]$_.ProcessId]} })',
  '$tcp=@(Get-NetTCPConnection -State Listen | ForEach-Object { @{port=[int]$_.LocalPort;pid=[int]$_.OwningProcess} })',
  '@{rows=$rows;tcp=$tcp} | ConvertTo-Json -Compress -Depth 4'
].join(';')
export async function windowsSnapshot(items) {
  const { stdout } = await promisify(execFile)(system('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 8500, maxBuffer: 4194304 })
  const { rows, tcp } = JSON.parse(stdout)
  const roots = new Set([...items].filter(s => s.child && s.child.exitCode === null).map(s => s.child.pid))
  return windowsTree(rows, tcp, roots)
}
export function stopWindows(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  execFileSync(system('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
    { windowsHide: true, timeout: 4500, stdio: 'ignore' })
}
