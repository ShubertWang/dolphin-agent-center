'use strict'

// Keep the actual draft as plain text so copying, attachments and submission work unchanged.
function composerKeys(input, previousText) {
  function onLastRow(value, caret) {
    if (caret === value.length) return true
    if (value.indexOf('\n', caret) !== -1) return false

    // A single paragraph can wrap across several screens. Measure the prefix
    // at the same text width without disturbing the selection or undo history.
    const style = getComputedStyle(input)
    const probe = document.createElement('textarea')
    probe.style.cssText = 'position:fixed;visibility:hidden;overflow:hidden;height:0'
    probe.style.width = input.clientWidth + 'px'
    probe.style.padding = style.padding
    probe.style.fontSize = style.fontSize
    probe.style.lineHeight = style.lineHeight
    probe.value = value.slice(0, caret)
    document.body.append(probe)
    const lastRow = probe.scrollHeight >= input.scrollHeight
    probe.remove()
    return lastRow
  }

  let pendingScroll = false
  function followCaret() {
    if (pendingScroll) return
    pendingScroll = true
    // List edits restore the final caret after the native input event.
    requestAnimationFrame(() => {
      pendingScroll = false
      const { value, selectionStart, selectionEnd } = input
      if (document.activeElement !== input || selectionStart !== selectionEnd) return
      const bottom = input.scrollHeight - input.clientHeight
      if (input.scrollTop < bottom && onLastRow(value, selectionStart)) input.scrollTop = bottom
    })
  }
  input.addEventListener('input', followCaret)
  input.addEventListener('selectionchange', followCaret)

  function replace(from, to, text, start, end = start) {
    if (input.value.length - (to - from) + text.length > input.maxLength) return false
    // Leave unchanged text outside the undo selection, especially the line before Enter.
    const old = input.value.slice(from, to)
    let left = 0, right = 0
    const common = Math.min(old.length, text.length)
    while (left < common && old[left] === text[left]) left++
    while (right < common - left && old.at(-1 - right) === text.at(-1 - right)) right++
    from += left
    to -= right
    text = text.slice(left, text.length - right)
    const direction = input.selectionDirection
    input.setSelectionRange(from, to)
    // Chromium records this as one native undo operation and emits the usual input event.
    if (!document.execCommand?.('insertText', false, text)) {
      input.setRangeText(text, from, to, 'end')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    input.setSelectionRange(start, end, direction)
    return true
  }

  function item(line) {
    const match = /^([ \t]*)(?:(\d{1,9})([.．、)）])(?!\d)|([-+*•])(?=\s|$))([ \t]*)(\[[ xX]\](?:[ \t]+|$))?(.*)$/.exec(line)
    if (!match) return
    const [, indent, digits, mark, bullet, gap, check = '', body] = match
    return { indent, digits, mark: mark || bullet, gap, check, body }
  }
  const prefix = row => row.indent + (row.digits || '') + row.mark + row.gap + row.check
  const render = row => prefix(row) + row.body
  const nextItem = (row, body = '') => ({ ...row, body, check: row.check ? '[ ] ' : '' })

  function editList(key, shift) {
    const { value, selectionStart: start, selectionEnd: end } = input
    if (key !== 'Tab' && start !== end) return false
    const before = value.slice(0, start)
    const from = before.lastIndexOf('\n') + 1
    const lines = value.slice(from).split('\n')
    const current = item(lines[0])
    if (!current || (before.match(/^[ \t]*(?:```|~~~)/gm) || []).length % 2) return false
    const depth = current.indent.length
    const offset = start - from - prefix(current).length
    const empty = !current.body.trim()
    if (key !== 'Tab') {
      if (offset < 0 || (key === 'Backspace' && !empty)) return false
      if (empty && !depth) return replace(from, from + lines[0].length, '', from)
    }
    const rows = [current]
    for (let i = 1; i < lines.length; i++) {
      const row = item(lines[i])
      if (!row) break
      rows.push(row)
    }
    // Track the most recent sibling at each indentation, forgetting children at a new parent.
    const levels = new Map()
    function remember(row) {
      for (const depth of levels.keys()) if (depth >= row.indent.length) levels.delete(depth)
      levels.set(row.indent.length, row)
    }
    for (const line of before.split('\n').slice(0, -1)) {
      const row = item(line)
      if (row) remember(row)
      else levels.clear()
    }
    const inserted = key === 'Enter' && !empty
    let last = 0
    let caret = start
    let anchor = end
    if (inserted) {
      const next = nextItem(current, current.body.slice(offset))
      if (!next.gap && next.mark !== '、') next.gap = ' '
      current.body = current.body.slice(0, offset)
      rows.splice(1, 0, next)
    } else {
      const outdent = shift || key !== 'Tab'
      if (outdent ? !depth : !levels.has(depth)) return false
      const branch = [...levels.values()]
      const parent = branch.findLast(row => row.indent.length < depth)
      const child = branch.find(row => row.indent.length > depth)
      const indent = outdent ? parent?.indent ?? current.indent.replace(/(?:\t| {1,4})$/, '')
        : child?.indent ?? current.indent + '    '
      // Move the selection and its descendants together. A selection ending at
      // the start of the next line excludes that line.
      let limit = from + lines[0].length
      while (end > limit + 1) {
        if (++last >= rows.length || rows[last].indent.length < depth) return false
        limit += lines[last].length + 1
      }
      // A newly inserted blank item does not own the children that follow it.
      if (rows[last].body.trim()) {
        while (rows[last + 1]?.indent.length > depth) last++
      }
      for (let i = 0; i <= last; i++) rows[i].indent = indent + rows[i].indent.slice(depth)
      if (empty && outdent && parent && !last) rows[0] = nextItem(parent)
    }

    // Renumber only affected levels in this contiguous list. Child sequences restart at 1.
    const changed = new Set([depth, rows[0].indent.length])
    for (const [i, row] of rows.entries()) {
      const level = row.indent.length
      if (level < Math.min(depth, rows[0].indent.length)) break
      if (changed.has(level) && row.digits && !(inserted && i === 0)) {
        const prev = levels.get(level)
        if (prev?.mark === row.mark) row.digits = String(Number(prev.digits) + 1)
        else if (i === 0 || (i === last + 1 && level === depth && !inserted)) row.digits = '1'
      }
      remember(row)
    }
    if (inserted) {
      caret = anchor = start + 1 + prefix(rows[1]).length
    } else {
      let position = from
      for (let i = 0; i <= last; i++) {
        const delta = render(rows[i]).length - lines[i].length
        if (start > position) caret += delta
        if (end > position) anchor += delta
        position += lines[i].length + 1
      }
    }
    const to = from + lines.slice(0, rows.length - Number(inserted)).join('\n').length
    const text = rows.map(render).join('\n')
    return replace(from, to, text, Math.max(from, caret), Math.max(from, anchor)) || key === 'Tab'
  }

  input.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
    if (e.metaKey || e.ctrlKey) {
      if (e.key === 'Enter') {
        e.preventDefault()
        input.form.requestSubmit()
      }
      return
    }
    if (e.altKey || (e.shiftKey && e.key !== 'Tab')) return
    if (e.key === 'ArrowUp' && !input.value) {
      const text = previousText()
      if (text && replace(0, 0, text, text.length)) e.preventDefault()
    } else if (['Tab', 'Enter', 'Backspace'].includes(e.key) && editList(e.key, e.shiftKey)) {
      e.preventDefault()
    }
  })
}
