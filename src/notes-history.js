/** Retained manuscript versions and unresolved saves survive history cleanup. */
import { readdir, readFile, rename, rm, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { createHash } from 'node:crypto'
import { readUndoChanges } from './notes-undo.js'

const key = reference => join(reference.notesRoot, reference.relativePath)
const isHistory = reference => /^(?:\.media-desk\/)?history\/[^/]+\/[^/]+\.md$/.test(reference.relativePath ?? '')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function references(value, result = new Map()) {
  if (!value || typeof value !== 'object') return result
  if (typeof value.notesRoot === 'string' && isHistory(value)) result.set(key(value), value)
  for (const child of Object.values(value)) references(child, result)
  return result
}

/**
 * Current content and retained recovery records must remain readable even when older receipts expire.
 * @param {object} store - Loaded Store with its saved write records.
 * @returns {Promise<Map<string, object>>} Required history references indexed by absolute path.
 */
export async function requiredHistory(store) {
  const state = store.state
  const keep = references([state.items, state.styles, state.skills, state.voice, state.notesUndo,
    state.skillRequests?.filter(row => row.status === 'prepared'),
    state.nativeRequests?.filter(row => !['accepted', 'rejected', 'failed', 'cancelled', 'superseded'].includes(row.status))])
  for (const entry of state.notesUndo ?? []) references(await readUndoChanges(entry, store.filesDir), keep)
  const accepted = new Set(state.receipts?.map(receipt => receipt.id))
  for (const record of store.writes.records) {
    if (!accepted.has(record.id) && record.status !== 'accepted' || record.observedConflicts?.length) references(record, keep)
    else {
      references(record.resolutions, keep)
      for (const file of record.files) references([file.candidate, file.beforeSnapshot, file.displacements, file.displaced], keep)
    }
  }
  return keep
}

/**
 * Run under the Store queue; retiring a journal precedes deletion so a restart cannot replay it.
 * @param {object} store - Owned Store whose accepted state and journals may be trimmed.
 * @returns {Promise<void>} Rejects on incomplete cleanup; accepted receipts remain durable.
 */
export async function pruneNotesHistory(store) {
  if (!store.state.items.some(row => row.content)) return
  await store.writes.inspect()
  const expired = references(store.state)
  if (!store.state.historyPolicy) {
    const backup = await store.migration.backup()
    await store.persist({ ...store.state, historyPolicy: { version: 1, backupId: backup.id } })
  }
  const next = structuredClone(store.state)
  const pendingUndos = new Set(store.writes.records.filter(row => row.undoOf && !next.receipts?.some(receipt => receipt.id === row.id) && row.status !== 'rejected').map(row => row.undoOf))
  next.notesUndo = (next.notesUndo ?? []).filter(row => pendingUndos.has(row.id))
  const withoutHistory = structuredClone(next)
  for (const item of withoutHistory.items) for (const version of [item, ...Object.values(item.otherLang ?? {})]) delete version.textHistory
  const activeRequests = [next.nativeRequests?.filter(row => !['accepted', 'rejected', 'failed', 'cancelled', 'superseded'].includes(row.status)), next.skillRequests?.filter(row => row.status === 'prepared')]
  const protectedRefs = references([withoutHistory.items, next.styles, next.skills, next.voice, next.notesUndo, activeRequests])
  const evidence = JSON.stringify([next.skills, next.styles, activeRequests, next.reviews])
  for (const item of next.items) for (const version of [item, ...Object.values(item.otherLang ?? {})]) {
    const retained = []
    for (const reference of version.textHistory ?? []) {
      if (protectedRefs.has(key(reference)) || evidence.includes(reference.sha256) || evidence.includes(reference.relativePath)) { retained.push(reference); continue }
      try {
        if (hash(await store.notes.readBytes(reference)) !== reference.sha256) retained.push(reference)
      } catch { retained.push(reference) }
    }
    if (version.textHistory) version.textHistory = retained
  }
  if (JSON.stringify(next) !== JSON.stringify(store.state)) await store.persist(next)

  const accepted = new Set(store.state.receipts?.map(receipt => receipt.id))
  const retained = new Set()
  const counts = new Map()
  for (const record of [...store.writes.records].reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const done = accepted.has(record.id) || record.status === 'accepted'
    if (!done || record.observedConflicts?.length || Object.keys(record.resolutions ?? {}).length) { retained.add(record); continue }
    const subjects = record.files.map(file => `${file.after.notesRoot}:${file.subjectId ?? file.workId}:${file.language ?? file.kind}`)
    if (subjects.some(subject => (counts.get(subject) ?? 0) < 1)) {
      retained.add(record)
      for (const subject of subjects) counts.set(subject, (counts.get(subject) ?? 0) + 1)
    }
    references(record, expired)
  }

  const retired = []
  for (const record of store.writes.records) {
    if (retained.has(record)) continue
    const directory = join(store.writes.root, '.retired-' + record.id)
    await rename(join(store.writes.root, record.id), directory)
    retired.push(directory)
  }
  store.writes.records = store.writes.records.filter(record => retained.has(record))
  const keep = await requiredHistory(store)
  // An interrupted cleanup retains its manifest until the next pass can finish removing its files.
  let names = []
  try { names = await readdir(store.writes.root) } catch (error) { if (error.code !== 'ENOENT') throw error }
  for (const name of names) if (/^\.retired-[a-f0-9-]{36}$/.test(name)) {
    const directory = join(store.writes.root, name)
    if (!retired.includes(directory)) retired.push(directory)
    let bytes
    try { bytes = await readFile(join(directory, 'pending.json'), 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error; bytes = await readFile(join(directory, 'proposal.json'), 'utf8') }
    references(JSON.parse(bytes), expired)
  }
  for (const record of retained) if (accepted.has(record.id) || record.status === 'accepted') {
    for (const file of record.files) references(file.publication, expired)
  }
  const cited = new Set()
  async function inspect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'history') continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await inspect(path)
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const text = await readFile(path, 'utf8')
        for (const [candidate, reference] of expired) if (text.includes(reference.relativePath) || text.includes(reference.sha256)) cited.add(candidate)
      }
    }
  }
  if ([...expired.keys()].some(path => !keep.has(path))) {
    const wikiRoot = store.notes.wikiRoot
    const roots = new Set([...store.notes.roots].map(root => {
      if (!wikiRoot) return root
      const rel = relative(wikiRoot, root)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? wikiRoot : root
    }))
    for (const root of roots) await inspect(root)
  }
  for (const [path, reference] of expired) {
    if (keep.has(path) || cited.has(path)) continue
    let bytes
    try { bytes = await store.notes.readBytes(reference) }
    catch (error) { if (error.code === 'notes/missing') continue; throw error }
    if (hash(bytes) !== reference.sha256) continue
    await unlink(path)
  }
  for (const directory of retired) await rm(directory, { recursive: true })

  const undo = new Set([...(store.state.notesUndo ?? []), ...store.writes.records.map(record => record.undoEntry)]
    .filter(Boolean).map(entry => entry.changes.relativePath))
  let entries = []
  try { entries = await readdir(join(store.filesDir, 'undo'), { withFileTypes: true }) } catch (error) { if (error.code !== 'ENOENT') throw error }
  for (const entry of entries) if (entry.isFile() && /^[a-f0-9-]{36}\.json$/.test(entry.name) && !undo.has(`undo/${entry.name}`)) {
    await unlink(join(store.filesDir, 'undo', entry.name))
  }
}
