// File objects stay in their own composer until the user submits.
function attachmentUI({ demo, call, destination, current, busy, notify, status }) {
  const el = (id) => document.getElementById(id)
  const pending = new Map()
  const limits = { count: 20, size: 256 * 1024 * 1024 }
  const image = (file) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(file.type)
  const format = (n) =>
    n < 1024 ? n + ' B' : n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
  const id = () => crypto.getRandomValues(new Uint32Array(4)).join('-')
  const key = (reply) => (reply ? current()?.id : destination())
  const list = (target) => pending.get(target) || []
  const preview = el('preview')
  let objectURL,
    previewSeq = 0
  function clear(target) {
    pending.delete(target)
  }
  // The Codex sandbox allows data: images but rejects blob: image sources.
  // Cache only a small thumbnail per draft. Upload and download the original file.
  async function imageSource(file, thumbnail = false) {
    if (!thumbnail && file.size <= 16 * 1024 * 1024) return readDataURL(file)
    const bitmap = await createImageBitmap(file)
    try {
      const limit = thumbnail ? 128 : 2560
      const ratio = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/png')
    } finally {
      bitmap.close()
    }
  }
  function render(reply) {
    const target = key(reply)
    const container = el(reply ? 'replyFiles' : 'draftFiles')
    container.replaceChildren()
    for (const entry of list(target)) {
      const { file } = entry
      const item = document.createElement('div')
      item.className = 'fileItem'
      const open = document.createElement('button')
      open.type = 'button'
      open.title = file.name
      const ext = document.createElement('b')
      ext.textContent = file.name.includes('.')
        ? file.name.split('.').pop().toUpperCase().slice(0, 5)
        : '文件'
      open.append(ext)
      if (image(file)) {
        entry.thumbnail ??= imageSource(file, true).catch(() => null)
        entry.thumbnail.then((src) => {
          if (!src || !ext.isConnected) return
          const img = document.createElement('img')
          img.alt = ''
          img.onload = () => ext.replaceWith(img)
          img.src = src
        })
      }
      const label = document.createElement('span')
      const size = document.createElement('small')
      label.textContent = file.name
      size.textContent = format(file.size)
      label.append(size)
      open.append(label)
      open.onclick = () => show(file, async () => file)
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = '×'
      remove.setAttribute('aria-label', '移除 ' + file.name)
      remove.onclick = () => {
        if (busy()) return
        pending.set(
          target,
          list(target).filter((f) => f !== entry),
        )
        render(reply)
      }
      item.append(open, remove)
      container.append(item)
    }
  }
  function add(reply, files) {
    if (busy()) return
    const target = key(reply)
    if (!target) return notify(Error('请先选择项目或需求'), reply)
    const entries = list(target)
    if (entries.length + files.length > limits.count)
      return notify(Error('每条消息最多 20 个附件'), reply)
    for (const file of files) {
      if (file.size > limits.size)
        return notify(Error(file.name + ' 超过 256 MB，可在需求中引用本机文件路径'), reply)
      if (new TextEncoder().encode(file.name).length > 255)
        return notify(Error('文件名过长，请缩短后重试'), reply)
    }
    for (const file of files) {
      if (entries.some((e) => e.file === file)) continue
      entries.push({ file })
    }
    pending.set(target, entries)
    status('', reply)
    render(reply)
  }
  for (const reply of [false, true]) {
    const form = el(reply ? 'respond' : 'compose')
    const input = form.querySelector('input[type=file]')
    const text = form.querySelector('textarea')
    form.querySelector('.attach').onclick = () => {
      if (!busy()) input.click()
    }
    input.onchange = () => {
      add(reply, Array.from(input.files))
      input.value = ''
      text.focus()
    }
    text.addEventListener('paste', (e) => {
      const files = Array.from(e.clipboardData?.files || [])
      if (files.length) {
        e.preventDefault()
        add(reply, files)
      }
    })
    form.ondragover = (e) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      form.classList.add('dropping')
    }
    form.ondragleave = (e) => {
      if (!form.contains(e.relatedTarget)) form.classList.remove('dropping')
    }
    form.ondrop = (e) => {
      form.classList.remove('dropping')
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      if (Array.from(e.dataTransfer.items).some((i) => i.webkitGetAsEntry?.()?.isDirectory))
        return notify(Error('目录请在正文中引用本机路径，或压缩后添加'), reply)
      add(reply, Array.from(e.dataTransfer.files))
      text.focus()
    }
  }
  for (const event of ['dragover', 'drop'])
    document.addEventListener(event, (e) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault()
    })
  // The standalone demo uses IndexedDB, keeping binary contents out of localStorage.
  function demoFile(file, body) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('agent-center-demo-files', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('files')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction('files', body ? 'readwrite' : 'readonly')
        const store = tx.objectStore('files')
        const req = body ? store.put(body, file) : store.get(file)
        tx.oncomplete = () => {
          db.close()
          resolve(req.result)
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error)
        }
      }
    })
  }
  function readDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error)
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(blob)
    })
  }
  async function submit(target, project, reply) {
    const entries = list(target)
    const saved = []
    for (const [i, entry] of entries.entries()) {
      if (!entry.saved) {
        const file = entry.file
        const meta = { name: file.name, size: file.size, type: file.type }
        status('正在添加 ' + (i + 1) + ' / ' + entries.length + ' · ' + file.name, reply)
        if (demo) {
          const token = id()
          await demoFile(token, file)
          entry.saved = { file: token, ...meta }
        } else {
          const upload = await call('file_begin', { project, ...meta })
          try {
            for (let offset = 0; offset < file.size; offset += upload.block) {
              const end = Math.min(file.size, offset + upload.block)
              const data = (await readDataURL(file.slice(offset, end))).split(',')[1]
              const result = await call('file_write', { file: upload.file, offset, data })
              if (result.offset !== end) throw Error('附件写入不完整，请重试')
              status(
                '附件 ' +
                  (i + 1) +
                  ' / ' +
                  entries.length +
                  ' · ' +
                  Math.floor((100 * end) / file.size) +
                  '%',
                reply,
              )
            }
            entry.saved = upload.file
          } catch (e) {
            call('file_cancel', { file: upload.file }).catch(() => {})
            throw e
          }
        }
      }
      saved.push(entry.saved)
    }
    if (saved.length) status('', reply)
    return saved
  }
  async function load(meta, ticket, version) {
    if (demo) return demoFile(meta.file)
    const chunks = []
    for (let offset = 0; offset < meta.size;) {
      if (version !== previewSeq) return
      const result = await call('file_read', { id: ticket, file: meta.file, offset })
      const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))
      if (!bytes.length) throw Error('附件读取不完整')
      chunks.push(bytes)
      offset += bytes.length
      if (version === previewSeq)
        el('previewBody').textContent = '正在读取 ' + Math.floor((offset * 100) / meta.size) + '%'
    }
    return new Blob(chunks, { type: meta.type })
  }
  async function show(meta, loader) {
    const version = ++previewSeq
    const body = el('previewBody')
    el('previewName').textContent = meta.name
    el('previewSize').textContent = format(meta.size)
    el('saveFile').hidden = true
    body.textContent = '正在读取…'
    preview.showModal()
    try {
      const file = await loader(version)
      if (version !== previewSeq) return
      if (!file) throw Error('附件不可用')
      objectURL = URL.createObjectURL(file)
      const link = el('saveFile')
      link.href = objectURL
      link.download = meta.name
      link.hidden = false
      if (image(meta) || /^(video|audio)\//.test(meta.type)) {
        const tag = image(meta) ? 'img' : meta.type.split('/')[0]
        const media = document.createElement(tag)
        media.controls = true
        media.alt = meta.name
        const src = tag === 'img' ? await imageSource(file).catch(() => null) : objectURL
        if (version !== previewSeq) return
        if (!src) throw Error('当前格式无法预览，可以下载副本。')
        media.onerror = () => {
          if (version === previewSeq) body.textContent = '当前格式无法预览，可以下载副本。'
        }
        media.src = src
        body.replaceChildren(media)
      } else if (
        /^text\//.test(meta.type) ||
        /\.(md|txt|csv|log|json|js|ts|css|py|xml|yaml|yml)$/i.test(meta.name)
      ) {
        const text = await file.slice(0, 65536).text()
        if (version === previewSeq)
          body.textContent = text + (file.size > 65536 ? '\n…仅预览前 64 KB' : '')
      } else body.textContent = '此格式可下载后使用本机应用打开。'
    } catch (e) {
      if (version === previewSeq) body.textContent = e.message
    }
  }
  el('dismissPreview').onclick = () => preview.close()
  preview.onclose = () => {
    previewSeq++
    if (objectURL) URL.revokeObjectURL(objectURL)
    el('previewBody').replaceChildren()
    el('saveFile').removeAttribute('href')
  }
  el('messages').addEventListener('click', (e) => {
    const token = e.target.closest('[data-file]')?.dataset.file
    if (!token) return
    const t = current()
    const file = t?.events.flatMap((e) => e.files || []).find((f) => f.file === token)
    if (file) show(file, (v) => load(file, t.id, v))
  })
  return { render, clear, submit, list }
}
