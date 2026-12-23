window.__ModuleLoader__.load({
  id: 'dolphin-agent-center',
  factory(require) {
    const { createElement: h, useRef, useEffect, useState } = require('react')
    async function request(body) {
      const response = await fetch('/dolphin-agent-center', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Dolphin-Panel': '1' },
        body: JSON.stringify(body)
      })
      if (!response.ok) throw Error('无法访问 DSH 本地看板，请检查登录和插件版本。')
      return response.json()
    }
    function apply(ctx) {
      const key = 'dolphin-agent-center'
      function Board() {
        const frame = useRef(null)
        const [html, setHtml] = useState('')
        const [error, setError] = useState('')
        useEffect(() => {
          let live = true
          async function receive({ source, data }) {
            if (!live || source !== frame.current?.contentWindow || data?.jsonrpc !== '2.0' || !data.id) return
            const reply = value => {
              if (live && source === frame.current?.contentWindow)
                source.postMessage({ jsonrpc:'2.0', id:data.id, ...value }, '*')
            }
            if (data.method === 'ui/initialize') return reply({ result: { hostContext: {} } })
            if (data.method !== 'tools/call') return
            try {
              const result = await request(data.params)
              reply({ result })
              if (result.structuredContent?.openSession)
                ctx.uiWorkspace.openSession(result.structuredContent.openSession)
            } catch (e) { reply({ error: { message: e.message } }) }
          }
          window.addEventListener('message', receive)
          request({ name:'panel' }).then(r => { if (live) setHtml(r.html) })
            .catch(e => { if (live) setError(e.message) })
          return () => { live = false; window.removeEventListener('message', receive) }
        }, [])
        if (!html) return h('p', { role:'status' }, error || '正在打开 Dolphin 智能体中心…')
        // Allow submit events for the panel's RPC handlers, but block native form navigation.
        return h('iframe', { title:'Dolphin 智能体中心', ref:frame,
          srcDoc:html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="form-action 'none'">`),
          sandbox:'allow-scripts allow-forms allow-downloads allow-modals', allow:'clipboard-write',
          style:{ width:'100%',height:'100%',border:0,display:'block',flex:1 } })
      }
      ctx.slots.inject('main', () => ctx.slots.register({ name:'main', key }, Board))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name:'sidebar.panellist', id:key, order:18, label:() => 'Dolphin 智能体中心'
      }, () => h('svg', {viewBox:'0 0 20 20',width:18,height:18,fill:'none',stroke:'currentColor',strokeWidth:1.6},
        h('rect',{x:2,y:3,width:16,height:14,rx:3}), h('path',{d:'M6 7v6M10 7v3M14 7v5'}))))
    }
    return { inject:['slots','uiWorkspace'], apply }
  }
})
