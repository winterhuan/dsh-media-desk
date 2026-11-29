/** Retired undo admits no new inverses, but unfinished legacy saves retain their identity. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Store } from '../src/store.js'
import { Notes } from '../src/notes.js'
import { applyOps } from '../src/ops.js'
import { notesUndoEntry } from '../src/notes-undo.js'
import { pruneNotesHistory } from '../src/notes-history.js'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'md-retired-undo-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const notesRoot = join(root, 'wiki', 'notes'), dataRoot = join(root, 'data')
  await mkdir(notesRoot, { recursive: true })
  const store = new Store(dataRoot)
  store.notes = new Notes({ selectedNotesRoot: notesRoot, notesRoot, notesRoots: [notesRoot], wikiRoot: join(root, 'wiki'), dataRoot })
  const result = await store.mutate('Add', draft => applyOps(draft, [{ op: 'add_item', title: 'Retained file', body: 'Current manuscript', language: 'en' }]))
  return { store, id: result.receipts[0].target, dataRoot }
}

test('new edits create no undo entries and removing registration retains the Wiki file', async t => {
  const { store, id } = await fixture(t)
  const before = (await store.read()).items.find(row => row.id === id)
  await store.mutate('Edit', draft => applyOps(draft, [{ op: 'update_item', id, body: 'Edited manuscript' }]))
  assert.equal(store.state.notesUndo?.length ?? 0, 0)
  await assert.rejects(store.undoLast(), { code: 'notes/undo-retired', status: 410 })
  await store.mutate('Remove registration', draft => applyOps(draft, [{ op: 'delete_item', id }]))
  assert.match((await store.notes.readBytes(before.content)).toString(), /Edited manuscript/)
  assert.equal((await store.read()).items.some(row => row.id === id), false)
})

test('pending legacy undo keeps its inverse through pruning and completes after cold restart', async t => {
  const { store, id, dataRoot } = await fixture(t)
  const legacyId = randomUUID()
  const inverse = await notesUndoEntry({ id: legacyId, label: 'Old edit', createdAt: new Date().toISOString(), files: [], changes: [
    { path: ['items', { id }, 'title'], before: { present: true, value: 'Earlier title' }, after: { present: true, value: 'Retained file' } },
  ] }, store.filesDir, store.state)
  await store.persist({ ...store.state, notesUndo: [inverse] })
  const before = await store.read(), draft = structuredClone(before)
  draft.items.find(row => row.id === id).title = 'Earlier title'
  const files = await store.notes.prepare(before, draft)
  const pending = await store.writes.prepare(before, draft, files, { label: 'Old pending undo', undoOf: legacyId, outcome: {} })
  await store.run(() => pruneNotesHistory(store))
  assert.equal(store.state.notesUndo[0].id, legacyId)
  const cold = new Store(dataRoot)
  cold.notes = store.notes
  await cold.read()
  const restored = await cold.retrySave(pending.id)
  assert.equal(restored.state.items.find(row => row.id === id).title, 'Earlier title')
  assert.equal(cold.state.notesUndo.length, 0)
  assert.equal(restored.acceptance.undoOf, legacyId)
  assert.equal((await cold.retrySave(pending.id)).acceptance.id, restored.acceptance.id)
})
