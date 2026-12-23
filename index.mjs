import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { createHandler, resource, tools } from './core/board.mjs'
import { runtimeFor, isRuntime } from './core/runtime.mjs'
import { dshAdapter } from './adapter.mjs'

export const name = 'dolphin-agent-center'
export const inject = ['webServer','workspaceRegistry','sessionController','workspaceController',
  'sessionQuery','sessionSkillCatalog','agentDefaultModel','permissionPresets','llm','tools']

const rules = readFileSync(new URL('./core/skills/dispatch/SKILL.md', import.meta.url), 'utf8')
  .split('## 专属对话执行规则')[1]
const exposed = new Set(['read_ticket','report','list_tickets','submit_ticket'])
const panelTools = new Set(tools.filter(t => t._meta?.ui?.visibility || isRuntime(t.name)).map(t => t.name))
function nativeDescription(text) { return text.replaceAll('Codex', 'DSH') }

export function apply(ctx) {
  const dir = join(homedir(), '.agent-center','dsh')
  const folder = join(dir,'runtime')
  mkdirSync(folder,{recursive:true,mode:0o700})
  const host = dshAdapter(ctx, BlockAssembler, rules)
  const { runtimeCall } = runtimeFor('dsh')
  function saveRoots() {
    const roots = host.projects()
    const file = join(folder,'workspaces.json')
    const tmp = file + '.' + process.pid
    writeFileSync(tmp, JSON.stringify(roots),{mode:0o600})
    renameSync(tmp,file)
    return roots
  }
  function runtime(method,args) {
    saveRoots()
    return runtimeCall(method,args)
  }
  const handle = createHandler(join(dir,'board.sqlite'), undefined, host.catalog, host.analyze,
    undefined, null, host.inspect, null, saveRoots, runtime, host)
  ctx.on('dispose', () => handle.close())

  async function call(method, args = {}) {
    if (method === 'panel') {
      const reply = handle({id:1,method:'resources/read',params:{uri:resource.uri}})
      const html = reply.result.contents[0].text.replace('data-mode="plugin"', 'data-mode="plugin" data-client="DSH"')
        .replace('指定执行模型时使用高推理强度。','模型按提供方、模型、可选推理强度列出。')
      return { html }
    }
    if (['snapshot','set_models','submit_ticket','summarize_ticket','route_ticket','start_ticket'].includes(method) ||
        (method === 'change' && args.action === 'publish' && !args.background)) await host.refreshModels(args.syncProjects)
    if (method === 'read_conclusion') {
      const ticket = handle.get(args.id)
      return {structuredContent:{ version:ticket.events.length, answer:await host.refreshThread(ticket,true) ?? null }}
    }
    if (method === 'snapshot') {
      const seen = new Set()
      const pending = handle.tickets().filter(t => {
        if (!t.thread || seen.has(t.thread) || !['active','blocked'].includes(t.status)) return false
        seen.add(t.thread)
        return true
      })
      // Bound concurrent cold history reads when a board has many blocked tickets.
      async function update() {
        while (pending.length) {
          const t = pending.pop()
          await host.refreshThread(t).catch(() => host.forget(t.thread))
        }
      }
      await Promise.all(Array.from({length:Math.min(4,pending.length)}, update))
    }
    if ((method === 'change' && args.action === 'accept') || method === 'manage_thread') {
      const ticket = handle.get(args.id)
      try { await host.refreshThread(ticket) }
      catch { host.forget(ticket.thread) }
    }
    const {result} = await handle({id:1,method:'tools/call',params:{name:method,arguments:args}})
    if (result.isError) result.content[0].text = nativeDescription(result.content[0].text)
    return result
  }
  ctx.effect(() => ctx.webServer.register({
    kind:'exact', path:'/dolphin-agent-center', auth:'required',
    async handler(req,res,peer) {
      if (peer?.principal?.kind !== 'owner' || req.method !== 'POST' || req.headers['x-dolphin-panel'] !== '1')
        return res.writeHead(403).end()
      res.setHeader('Content-Type','application/json')
      res.setHeader('Cache-Control','no-store')
      try {
        let raw = ''
        for await (const chunk of req.setEncoding('utf8')) {
          raw += chunk
          if (raw.length > 1048576) return res.writeHead(413).end()
        }
        const { name:method, arguments:args } = JSON.parse(raw)
        if (method !== 'panel' && !panelTools.has(method)) return res.writeHead(403).end()
        res.end(JSON.stringify(await call(method,args)))
      } catch {
        res.end(JSON.stringify({ isError:true,content:[{type:'text',text:'DSH 请求失败，请核对工作区、会话和插件版本。'}] }))
      }
    }
  }))

  // DSH native tools are scoped to the caller's Workspace. User-only panel
  // operations (acceptance, model settings, permissions) never enter this list.
  for (const tool of tools) {
    const method = tool.name
    if (!exposed.has(method) && !(isRuntime(method) && !tool._meta)) continue
    const parameters = structuredClone(tool.inputSchema)
    if (method === 'report') parameters.properties.action.enum = ['advance','block','resume','return','comment']
    if (parameters.properties.project) {
      delete parameters.properties.project
      parameters.required = parameters.required.filter(k => k !== 'project')
    }
    ctx.tools.register({
      name:method, host:'independent', parameters,
      description:method === 'report' ? '只向本会话绑定的任务回报，先 read_ticket 核对版本。' :
        nativeDescription(tool.description) + ' 仅限当前工作区。',
      output:{schema:{type:'string'},render:(_,text) => [{type:'text',text}]},
      async execute(input,exec) {
        const session = exec.agent?.id
        const workspaces = ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(session))
        if (!session || workspaces.length !== 1) throw Error('无法核对当前 DSH 工作区')
        const w = workspaces[0]
        const args = {...input}
        if (tool.inputSchema.properties.project) args.project = w.id
        if (method === 'report' || method === 'read_ticket') {
          const ticket = handle.get(args.id)
          if (ticket.project !== w.id || (method === 'report' &&
              (ticket.thread !== session || !parameters.properties.action.enum.includes(args.action))))
            throw Error('任务与当前工作区或专属会话不符')
        }
        if (method === 'submit_ticket') await call('register_project',{project:w.id,name:w.title || w.path})
        const r = await call(method,args)
        if (r.isError) throw Error(r.content[0].text)
        return JSON.stringify(r.structuredContent)
      }
    })
  }
}
