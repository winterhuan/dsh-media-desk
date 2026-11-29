/** File acceptance is independent from final chat output and preserves the exact saved bytes. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WriteOwner } from '../src/write-owner.js'
import { Store } from '../src/store.js'
import { Notes } from '../src/notes.js'
import { SkillDesk } from '../src/skill-desk.js'
import { Producer } from '../src/produce.js'
import { MediaFiles } from '../src/media-files.js'
import { applyOps } from '../src/ops.js'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'media-file-completion-')))
  const wikiRoot = join(root, 'wiki'), notesRoot = join(wikiRoot, 'notes'), dataRoot = join(root, 'data')
  await mkdir(notesRoot, { recursive: true })
  const owner = new WriteOwner(dataRoot, wikiRoot)
  await owner.acquire()
  const store = new Store(dataRoot, owner)
  store.notes = new Notes(owner)
  t.after(async () => { await owner.drain(); await owner.release(); await rm(root, { recursive: true, force: true }) })
  const settings = { read: async () => ({ generateImages: false, imageCount: 2, shotCount: 6 }) }
  const producer = new Producer({ store, settings, native: {}, ready: () => false })
  const skill = new SkillDesk({ store, settings, producer })
  const added = await store.mutate('Idea', draft => applyOps(draft, [{ op: 'add_item', title: 'Saved manuscript', body: 'Idea', language: 'en' }]))
  const id = added.receipts[0].target
  const current = async () => (await store.read()).items.find(row => row.id === id)
  const save = async text => {
    const item = await current()
    const path = join(item.content.notesRoot, item.content.relativePath)
    await writeFile(path, (await readFile(path, 'utf8')).replace(/\n---\n[\s\S]*$/, '\n---\n\n' + text))
    return current()
  }
  const plan = { title: 'Saved manuscript', coverText: 'Saved', cover: 'Paper', facts: [], outline: [], images: [], shots: [] }
  const input = async requestId => ({ source: 'file', requestId, expectedContent: { [id]: (await current()).content }, plan,
    result: { sources: (await current()).noteMetadata?.sources ?? [], ruleChecks: [] } })
  return { store, skill, producer, id, current, save, input }
}

test('file completion preserves bytes, accepts a flexible plan, fixes the original and returns old receipts after edits', async t => {
  const { store, skill, id, current, save, input } = await fixture(t)
  const { request } = await skill.begin({ id, format: 'article', withImages: false })
  const written = await save('First article')
  const path = join(written.content.notesRoot, written.content.relativePath)
  const bytes = await readFile(path)
  const args = await input(request.id)
  const result = await skill.commit(args)
  assert.equal(result.accepted, true)
  assert.deepEqual(await readFile(path), bytes)
  const original = (await current()).production.aiVersion
  assert.equal(await store.notes.readFixed(original, id), 'First article')
  await save('Edited article')
  assert.equal((await skill.commit(args)).acceptance.id, result.acceptance.id)
  assert.equal((await current()).body, 'Edited article')
  await skill.commit(await input(request.id))
  assert.deepEqual((await current()).production.aiVersion, original)
  await assert.rejects(skill.commit({ ...args, plan: { ...args.plan, cover: 'Different' } }), /different completion metadata/)
})

test('stale bytes and changed language cannot complete; regeneration keeps the preceding manuscript and undo is retired', async t => {
  const { store, skill, id, current, save, input } = await fixture(t)
  const first = await skill.begin({ id, format: 'article' })
  await save('First draft')
  const stale = await input(first.request.id)
  await save('Later draft')
  await assert.rejects(skill.commit(stale), /changed|变化/)
  await store.mutate('Change request language', draft => { draft.skillRequests.find(row => row.id === first.request.id).language = 'zh' })
  await assert.rejects(skill.commit(await input(first.request.id)), /association changed/)
  await store.mutate('Restore request language', draft => { draft.skillRequests.find(row => row.id === first.request.id).language = 'en' })
  await skill.commit(await input(first.request.id))
  const next = await skill.begin({ id, format: 'article' })
  assert.equal(await store.notes.readFixed((await current()).previousVersion, id), 'Later draft')
  await save('Second article')
  await assert.rejects(skill.commit(await input(first.request.id)), /association changed/)
  await skill.commit(await input(next.request.id))
  const work = await current()
  await store.manuscript({ id, version: 'previous', restore: true, expectedContent: work.content })
  assert.equal((await current()).body, 'Later draft')
  assert.deepEqual((await current()).production.aiVersion, work.production.aiVersion)
  assert.equal(store.canUndo, false)
  await assert.rejects(store.undoLast(), { code: 'notes/undo-retired' })
})


test('a failed acceptance retries the same saved candidate and cancelled production refuses completion', async t => {
  const { store, skill, id, current, save, input } = await fixture(t)
  const { request } = await skill.begin({ id, format: 'article' })
  await save('A recoverable manuscript')
  const args = await input(request.id)
  const persist = store.persist.bind(store)
  store.persist = async (state, validate) => {
    if (state.receipts?.some(row => row.resultKey?.startsWith('file:'))) throw Object.assign(new Error('Fixture disk failure'), { code: 'ENOSPC' })
    return persist(state, validate)
  }
  let pending
  try { await skill.commit(args); assert.fail('Expected disk failure') }
  catch (error) { assert.equal(error.code, 'ENOSPC'); pending = error.pendingId }
  finally { store.persist = persist }
  assert.ok(pending)
  assert.equal((await current()).body, 'A recoverable manuscript')
  const accepted = await skill.commit(args)
  assert.equal(accepted.acceptance.id, pending)
  const next = await skill.begin({ id, format: 'article' })
  await skill.execute('cancel', { requestId: next.request.id })
  await assert.rejects(skill.commit(await input(next.request.id)), /association changed/)
})

test('selected media use bounded workers; one failed image preserves text and can be retried alone', async t => {
  const { store, skill, producer, id, current, save, input } = await fixture(t)
  skill.desk.nativeSessions = {}
  producer.ready = () => true
  producer.media = new MediaFiles(store)
  let calls = 0, active = 0, maximum = 0
  producer.generate = async () => {
    const n = ++calls; maximum = Math.max(maximum, ++active)
    await new Promise(resolve => setTimeout(resolve, 10)); active--
    if (n === 2) throw new Error('One image failed')
    return { buffer: Buffer.from('89504e470d0a1a0a000000000000ff80', 'hex'), ext: '.png' }
  }
  const drain = async () => { while (producer.pending.size) await Promise.allSettled([...producer.pending]) }
  const { request } = await skill.begin({ id, format: 'article', withImages: true })
  await save('Text survives image failure')
  const args = await input(request.id)
  args.plan.images = Array.from({ length: 4 }, (_, i) => ({ caption: 'Image ' + i, prompt: 'Paper ' + i }))
  await skill.commit(args)
  await drain()
  const work = await current()
  assert.equal(work.body, 'Text survives image failure')
  assert.equal(calls, 5)
  assert.ok(maximum <= 3)
  const assets = [work.production.cover, ...work.production.images]
  assert.equal(assets.filter(row => row.status === 'failed').length, 1)
  const failed = assets.findIndex(row => row.status === 'failed')
  await producer.regenerate(id, failed === 0 ? 'cover' : 'image:' + (failed - 1))
  await drain()
  assert.equal(calls, 6)
  assert.equal((await current()).production.status, 'done')
  assert.deepEqual((await current()).production.aiVersion, work.production.aiVersion)
})

test('cancelling accepted media preserves the manuscript and an explicit retry revives only that image', async t => {
  const { skill, producer, id, current, save, input } = await fixture(t)
  skill.desk.nativeSessions = {}
  producer.ready = () => true
  producer.media = new MediaFiles(producer.store)
  let entered
  const started = new Promise(resolve => { entered = resolve })
  producer.generate = async (image, prompt, { signal }) => {
    entered()
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }))
  }
  const { request } = await skill.begin({ id, format: 'article', withImages: true })
  await save('Accepted before image cancellation')
  await skill.commit(await input(request.id))
  await started
  await producer.invalidate(id)
  while (producer.pending.size) await Promise.allSettled([...producer.pending])
  assert.equal((await current()).production.cover.status, 'cancelled')
  producer.generate = async () => ({ buffer: Buffer.from('89504e470d0a1a0a000000000000ff80', 'hex'), ext: '.png' })
  await producer.regenerate(id, 'cover')
  while (producer.pending.size) await Promise.allSettled([...producer.pending])
  assert.equal((await current()).production.status, 'done')
  assert.equal((await current()).body, 'Accepted before image cancellation')
})
