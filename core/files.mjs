import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const maxSize = 256 * 1024 * 1024
const block = 192 * 1024
const number = { type: 'integer', minimum: 0 }
const text = { type: 'string' }

export function fileTools(tool, appOnly) {
  return [
    tool(
      'file_begin',
      '为用户选择的附件分配本地存储。',
      { project: text, name: text, size: number, type: text },
      ['project', 'name', 'size', 'type'],
      appOnly,
    ),
    tool(
      'file_write',
      '按顺序写入附件片段。',
      { file: text, offset: number, data: text },
      ['file', 'offset', 'data'],
      appOnly,
    ),
    tool(
      'file_read',
      '从本条需求读取附件片段。',
      { file: text, id: number, offset: number },
      ['file', 'id', 'offset'],
      appOnly,
    ),
    tool('file_cancel', '撤销尚未发出的附件。', { file: text }, ['file'], appOnly),
  ]
}

// IDs and storage paths are assigned locally. A client cannot choose a destination path.
export function fileStore(db, root, checkProject) {
  db.exec(`CREATE TABLE IF NOT EXISTS attachments (
    file TEXT PRIMARY KEY, project TEXT NOT NULL, ticket INTEGER,
    name TEXT NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL
  )`)
  const path = (row) => join(root, row.file, row.name)
  const lookup = (file) => {
    const row = db.prepare('SELECT * FROM attachments WHERE file=?').get(file)
    if (!row) throw Error('附件不存在或已过期，请重新添加')
    return row
  }
  function remove(row) {
    if (row.ticket != null) throw Error('已发送的附件不能撤销')
    rmSync(join(root, row.file), { recursive: true, force: true })
    db.prepare('DELETE FROM attachments WHERE file=? AND ticket IS NULL').run(row.file)
  }
  function execute(name, args) {
    if (!root) throw Error('未配置附件目录')
    if (name === 'file_begin') {
      checkProject(args.project)
      if (
        typeof args.name !== 'string' ||
        !args.name.trim() ||
        /[\x00-\x1f/\\]/.test(args.name) ||
        /^\.{1,2}$/.test(args.name) ||
        Buffer.byteLength(args.name) > 255
      )
        throw Error('附件文件名无效')
      if (!Number.isSafeInteger(args.size) || args.size < 0 || args.size > maxSize)
        throw Error('单个附件不能超过 256 MB')
      if (typeof args.type !== 'string' || args.type.length > 128) throw Error('文件类型无效')
      for (const row of db
        .prepare('SELECT file FROM attachments WHERE ticket IS NULL AND created<?')
        .all(Date.now() - 86400000))
        remove(row)
      const file = randomUUID()
      mkdirSync(join(root, file), { recursive: true, mode: 0o700 })
      writeFileSync(path({ file, name: args.name }), '', { flag: 'wx', mode: 0o600 })
      db.prepare('INSERT INTO attachments(file,project,name,size,type,created) VALUES(?,?,?,?,?,?)').run(
        file,
        args.project,
        args.name,
        args.size,
        args.type,
        Date.now(),
      )
      return { file, block }
    }
    const row = lookup(args.file)
    if (name === 'file_cancel') {
      remove(row)
      return { cancelled: true }
    }
    if (!Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > row.size)
      throw Error('附件位置无效')
    if (name === 'file_write') {
      if (row.ticket != null || statSync(path(row)).size !== args.offset)
        throw Error('附件已发送或写入位置不匹配')
      if (typeof args.data !== 'string' || args.data.length > (block * 4) / 3)
        throw Error('附件分片过大')
      const bytes = Buffer.from(args.data, 'base64')
      if (
        !bytes.length ||
        bytes.toString('base64') !== args.data ||
        bytes.length + args.offset > row.size
      )
        throw Error('附件数据无效')
      appendFileSync(path(row), bytes)
      return { offset: args.offset + bytes.length }
    }
    if (!Number.isSafeInteger(args.id) || row.ticket !== args.id) throw Error('附件不属于此需求')
    const bytes = Buffer.alloc(Math.min(block, row.size - args.offset))
    const fd = openSync(path(row), 'r')
    try {
      const n = readSync(fd, bytes, 0, bytes.length, args.offset)
      if (n !== bytes.length) throw Error('附件数据不完整')
      return { data: bytes.toString('base64') }
    } finally {
      closeSync(fd)
    }
  }
  function bind(ticket, ids) {
    if (!Array.isArray(ids) || ids.length > 20 || new Set(ids).size !== ids.length)
      throw Error('每条消息最多 20 个不同附件')
    return ids.map((file) => {
      const row = lookup(file)
      if (row.project !== ticket.project || row.ticket != null || statSync(path(row)).size !== row.size)
        throw Error('附件项目不匹配、已发送或未传完')
      db.prepare('UPDATE attachments SET ticket=? WHERE file=?').run(ticket.id, file)
      return { file, name: row.name, size: row.size, type: row.type }
    })
  }
  function paths(ticket) {
    return db
      .prepare('SELECT file,name,size,type FROM attachments WHERE ticket=?')
      .all(ticket.id)
      .map((row) => ({ ...row, path: path(row) }))
  }
  return { execute, bind, paths }
}
