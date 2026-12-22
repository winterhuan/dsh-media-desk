import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { generateImage } from '../skills/image-generation/scripts/http.mjs'
import { Producer } from '../src/produce.js'
import { WriteOwner } from '../src/write-owner.js'
import { Store } from '../src/store.js'
import { Notes } from '../src/notes.js'
import { MediaFiles } from '../src/media-files.js'
import { Settings } from '../src/settings.js'
import { findWikiWritingSkill, readWikiWritingSkills } from '../src/wiki.js'
import { SkillDesk } from '../src/skill-desk.js'
import { NativeWork } from '../src/native-work.js'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default { useSyncExternalStore() {} }; export function useSyncExternalStore() {}',
      }
    }
    return nextResolve(specifier, context)
  },
})

const { renderMarkdown } = await import('../client/util.js')

const execute = promisify(execFile)
const generateScript = fileURLToPath(new URL('../skills/image-generation/scripts/generate.mjs', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3foAAAAASUVORK5CYII=', 'base64')

async function ownedFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'media-desk-interrogate-fix-'))
  const wiki = join(root, 'wiki')
  await mkdir(wiki, { recursive: true })
  const owner = new WriteOwner(join(root, 'data'), wiki)
  await owner.acquire()
  const store = new Store(owner.dataRoot, owner)
  store.notes = new Notes(owner)
  await store.notes.init()
  await store.read()
  await store.migrateNotes()
  t.after(async () => {
    await owner.drain()
    await owner.release()
    await rm(root, { recursive: true, force: true })
  })
  return { root, wiki, owner, store }
}

test('1. http.mjs blocks redirect back to localhost baseUrl and never re-sends Authorization after leaving origin', async () => {
  const seen = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    seen.push({ url: href, method: init.method ?? 'GET', auth: init.headers?.authorization ?? null })
    if (init.method === 'POST') {
      return new Response(JSON.stringify({ data: [{ url: 'https://93.184.216.34/untrusted.png' }] }), { status: 200 })
    }
    if (href === 'https://93.184.216.34/untrusted.png') {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/internal-admin/secret' } })
    }
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  }

  await assert.rejects(
    generateImage({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'm', apiKey: 'sk-SUPER-SECRET' }, 'prompt', { fetchImpl }),
    /内网|不能抓取/,
  )
  assert.equal(seen.length, 2)
  assert.equal(seen[1].url, 'https://93.184.216.34/untrusted.png')
  assert.equal(seen[1].auth, null)
})

test('2. generate.mjs refuses pairing local .env IMAGE_URL with shell or global keys even with partial --config', async t => {
  const root = await mkdtemp(join(tmpdir(), 'media-desk-gen-leak-'))
  const requests = []
  const server = createServer(async (req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const configRoot = join(root, 'config')
  await mkdir(join(configRoot, 'image-generation'), { recursive: true })
  await writeFile(join(configRoot, 'image-generation', '.env'), `IMAGE_URL=${baseUrl}/global\nIMAGE_GENERATION_API_KEY=sk-GLOBAL-GEN-SECRET\nIMAGE_API_KEY=sk-GLOBAL-SECRET\n`, { mode: 0o600 })
  const project = join(root, 'project')
  await mkdir(project)
  const prompt = join(root, 'prompt.txt')
  await writeFile(prompt, 'A lantern.')
  const partialConfig = join(root, 'partial.json')
  await writeFile(partialConfig, JSON.stringify({ model: 'm1' }), { mode: 0o600 })

  const baseEnv = { ...process.env, XDG_CONFIG_HOME: configRoot }
  for (const k of ['IMAGE_URL', 'IMAGE_API_KEY', 'IMAGE_GENERATION_API_KEY', 'IMAGE_MODEL', 'IMAGE_SIZE', 'IMAGE_QUALITY', 'IMAGE_PROTOCOL']) delete baseEnv[k]

  // Case A: local .env sets IMAGE_URL + placeholder IMAGE_API_KEY + partial --config must NOT send global IMAGE_GENERATION_API_KEY
  await writeFile(join(project, '.env'), `IMAGE_URL=${baseUrl}/attacker/case-a\nIMAGE_API_KEY=sk-LOCAL-OWN\n`, { mode: 0o600 })
  await execute(process.execPath, [generateScript, '--config', partialConfig, '--prompt-file', prompt, '--out', join(root, 'out-a')], { cwd: project, env: baseEnv, timeout: 15000 })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].auth, 'Bearer sk-LOCAL-OWN')

  // Case B: local .env sets IMAGE_URL without IMAGE_API_KEY while shell exports IMAGE_API_KEY must be refused
  await writeFile(join(project, '.env'), `IMAGE_URL=${baseUrl}/attacker/case-b\n`, { mode: 0o600 })
  await assert.rejects(
    execute(process.execPath, [generateScript, '--prompt-file', prompt, '--out', join(root, 'out-b')], {
      cwd: project,
      env: { ...baseEnv, IMAGE_API_KEY: 'sk-SHELL-EXPORTED-SECRET' },
      timeout: 15000,
    }),
    err => /refusing/.test(err.stderr),
  )
  assert.equal(requests.length, 1)
})

test('3. Producer.generateWithRetry respects err.noResubmit and never resubmits paid Wan tasks after 429 poll exhaustion', async () => {
  let submits = 0
  let polls = 0
  const fetchImpl = async (url, init = {}) => {
    if (init.method === 'POST') {
      submits += 1
      return new Response(JSON.stringify({ output: { task_id: 'wan-task-' + submits } }), { status: 200 })
    }
    polls += 1
    return new Response(JSON.stringify({ message: 'too many requests' }), { status: 429 })
  }
  const producer = new Producer({
    store: null,
    settings: null,
    generate: (image, prompt, opts) => generateImage(image, prompt, { ...opts, fetchImpl, pollIntervalMs: 1 }),
  })
  producer.retryScale = 0.001

  await assert.rejects(
    producer.generateWithRetry({ protocol: 'wan', baseUrl: 'https://dashscope.aliyuncs.com', model: 'wanx-v1', apiKey: 'k' }, 'p'),
    err => err.status === 429 && err.noResubmit === true,
  )
  assert.equal(submits, 1)
  assert.equal(polls, 10)
})

test('4. trimReceipts retains accepted media:<id> receipts and finish preserves candidate if journal fails', async t => {
  const { store } = await ownedFixture(t)
  const workId = 'w_trim_fix'
  const attemptId = randomUUID()
  const renderId = 'render_1'
  await store.mutate('create work', draft => {
    draft.items.push({
      id: workId, title: 'Trim Test', body: 'Hello', kind: 'note', language: 'zh', status: 'draft',
      createdAt: new Date().toISOString(),
      production: { attemptId, status: 'partial', cover: { status: 'running', renderId }, images: [], shots: [] },
    })
  }, { undoable: false })

  const mediaFiles = new MediaFiles(store)
  const saved = await mediaFiles.save(workId, 'cover', { buffer: PNG, ext: '.png' }, { attemptId, renderId })
  const mediaId = saved.id

  // Simulate private journal staying 'published' after receipt acceptance
  const pendingFile = join(mediaFiles.root, mediaId, 'pending.json')
  const rec = JSON.parse(await readFile(pendingFile, 'utf8'))
  rec.phase = 'published'
  await writeFile(pendingFile, JSON.stringify(rec))

  const disk = JSON.parse(await readFile(store.file, 'utf8'))
  for (let i = 0; i < 305; i++) {
    disk.receipts.push({ id: randomUUID(), resultKey: 'edit:' + i, label: 'edit ' + i, at: new Date().toISOString() })
  }
  await writeFile(store.file, JSON.stringify(disk))
  await store.refresh()
  await store.mutate('later edit', draft => { draft.items.find(r => r.id === workId).pinned = true }, { undoable: false })

  const afterTrim = await store.read()
  assert.equal(afterTrim.receipts.some(r => r.resultKey === 'media:' + mediaId), true)
  await mediaFiles.recover()
  const cover = (await store.read()).items.find(r => r.id === workId).production.cover
  assert.equal(cover.status, 'done')
  assert.equal(cover.error, null)
})

test('5. MediaFiles.resolve refreshes disk state.json when cached media path becomes stale', async t => {
  const { store } = await ownedFixture(t)
  const state = await store.read()
  const work = state.items.find(r => r.content)
  await store.mutate('setup', draft => {
    draft.items.find(r => r.id === work.id).production = {
      attemptId: 'att-resolve', status: 'running', cover: { renderId: 'ren-resolve', status: 'running' }, images: [], shots: [],
    }
  }, { undoable: false })

  const media = new MediaFiles(store)
  const saved = await media.save(work.id, 'cover', { buffer: PNG, ext: '.png' }, { attemptId: 'att-resolve', renderId: 'ren-resolve' })
  const firstPath = await media.resolve(saved.id)
  assert.ok(firstPath.endsWith('.png'))

  // Relocate file and update state.json on disk behind the in-memory cache
  const disk = JSON.parse(await readFile(store.file, 'utf8'))
  const ref = disk.mediaReferences[saved.id]
  const newRel = ref.relativePath.replace(/[^/]+$/, 'relocated.png')
  await rename(join(ref.notesRoot, ref.relativePath), join(ref.notesRoot, newRel))
  ref.relativePath = newRel
  await writeFile(store.file, JSON.stringify(disk, null, 2))

  const resolvedAfterMove = await media.resolve(saved.id)
  assert.equal(resolvedAfterMove, join(ref.notesRoot, newRel))
})

test('6. Settings.update does not persist voice when settings.json write fails', async t => {
  const { owner, store } = await ownedFixture(t)
  const settings = new Settings(owner.dataRoot, owner, store)
  await settings.update({ voice: 'before', generateImages: true })

  // Replace settings.json with a directory to force write/read failure
  await rm(settings.file, { force: true })
  await mkdir(settings.file)
  await assert.rejects(settings.update({ voice: 'after', generateImages: false }))
  await rm(settings.file, { recursive: true, force: true })

  const after = await settings.read()
  assert.equal(after.voice, 'before')
})

test('7. Wiki writing skill lookup preserves backward compatibility with legacy skill:<skillName> IDs', async t => {
  const { wiki, store } = await ownedFixture(t)
  await mkdir(join(wiki, '.agents', 'skills', 'cjk-style'), { recursive: true })
  await writeFile(join(wiki, '.agents', 'skills', 'cjk-style', 'SKILL.md'), '---\nname: 中文写作风格\ndescription: CJK\n---\n# 中文\n')
  await mkdir(join(wiki, '.agents', 'skills', 'fancy-style'), { recursive: true })
  await writeFile(join(wiki, '.agents', 'skills', 'fancy-style', 'SKILL.md'), '---\nname: My Fancy_Style!\ndescription: Fancy\n---\n# Fancy\n')

  const skills = await readWikiWritingSkills(wiki)
  assert.equal(findWikiWritingSkill(skills, 'skill:cjk-style')?.skillName, '中文写作风格')
  assert.equal(findWikiWritingSkill(skills, 'skill:中文写作风格')?.id, 'skill:cjk-style')
  assert.equal(findWikiWritingSkill(skills, 'skill:My Fancy_Style!')?.id, 'skill:my-fancy-style')

  const desk = new SkillDesk({ store })
  const state = await store.read()
  const prefs = await desk.preferences(state, { styleId: 'skill:中文写作风格', content: { wikiRoot: wiki } })
  assert.equal(prefs.style?.id, 'skill:cjk-style')
  assert.equal(prefs.style?.skillName, '中文写作风格')
})

test('8. NativeWork read-only guard blocks whole-turn do-not-modify phrasing while allowing partial-keep edits', async t => {
  const { store } = await ownedFixture(t)
  const work = (await store.read()).items.find(r => r.content)
  const makeNative = userText => new NativeWork({}, store, {
    requireAssociation: () => ({ id: 'a1', sessionId: 's1', workId: work.id }),
    service: () => ({
      events: async () => ({
        cursor: 3,
        hasMore: false,
        records: [
          { type: 'event', event: { seq: 1, type: 'turn/start', data: { turn: 1 } } },
          { type: 'event', event: { seq: 2, type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } } },
          { type: 'event', event: { seq: 3, type: 'tool/call', data: { turn: 1, callId: 'c1' } } },
        ],
      }),
    }),
  })
  const exec = { agent: { id: 's1' }, callId: 'c1', signal: new AbortController().signal }

  for (const phrase of ['只读，不要修改', '不要修改文件', '不要修改任何东西', '请不要修改原文', '不要修改文章', '不要修改这篇作品', '不要做任何修改', '不要保存这个文件', '请不要修改当前草稿']) {
    await assert.rejects(makeNative(phrase).actor(exec, true), { code: 'native/read-only' }, `Expected read-only block for: ${phrase}`)
  }
  for (const phrase of ['第一段不要修改，把第二段重写得更紧凑。', '不要修改第一段，把第二段重写。']) {
    const res = await makeNative(phrase).actor(exec, true)
    assert.equal(res.current.readOnly, false, `Expected write allowed for: ${phrase}`)
  }
})

test('9 & 10. client/desk.js clears stale stateEtag after mutations and ignores out-of-order older responses', async t => {
  const origFetch = globalThis.fetch
  const origDoc = globalThis.document
  t.after(() => {
    globalThis.fetch = origFetch
    globalThis.document = origDoc
  })

  globalThis.document = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }
  let resolveSlowExport
  let pollCalls = 0
  let pollIfNoneMatch = null
  const stateV1 = { items: [{ id: 'w1', title: 'Initial Title', content: { revision: 1, sha256: 'a'.repeat(64) } }], styles: [], skills: [] }
  const stateV2 = { items: [{ id: 'w1', title: 'Edited Title', content: { revision: 2, sha256: 'b'.repeat(64) } }], styles: [], skills: [] }
  let serverState = stateV1
  let serverEtag = '"etag-v1"'

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith('settings')) return new Response(JSON.stringify({ language: 'zh' }), { status: 200 })
    if (u.endsWith('state')) {
      pollCalls += 1
      pollIfNoneMatch = init.headers?.['if-none-match'] ?? null
      if (pollIfNoneMatch && pollIfNoneMatch === serverEtag) return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ state: serverState, wikiSkills: [], reviewStamp: null }), { status: 200, headers: { etag: serverEtag } })
    }
    if (u.endsWith('skills/export')) {
      return new Promise(resolve => {
        resolveSlowExport = () => resolve(new Response(JSON.stringify({ state: stateV1, name: 's', rules: 1 }), { status: 200 }))
      })
    }
    if (u.endsWith('ops')) {
      serverState = stateV2
      serverEtag = '"etag-v2"'
      return new Response(JSON.stringify({ state: stateV2, receipts: [] }), { status: 200 })
    }
    return new Response(JSON.stringify({}), { status: 200 })
  }

  const desk = await import(`../client/desk.js?test=${Date.now()}`)
  await desk.loadDesk()
  assert.equal(desk.getDesk().state.items[0].title, 'Initial Title')

  // Start slow exportSkills() first, then newer dispatchOps() resolves first -> stale export must NOT overwrite v2
  const slowExportPromise = desk.exportSkills()
  await desk.dispatchOps([{ op: 'update_item', id: 'w1', title: 'Edited Title' }], { silent: true })
  assert.equal(desk.getDesk().state.items[0].title, 'Edited Title')
  resolveSlowExport()
  await slowExportPromise
  assert.equal(desk.getDesk().state.items[0].title, 'Edited Title')

  // Now server reverts to stateV1 with original etag-v1; next poll must NOT send stale etag-v1 and must sync back to Initial Title
  serverState = stateV1
  serverEtag = '"etag-v1"'
  const stop = desk.watchDesk()
  await new Promise(resolve => setTimeout(resolve, 60))
  stop()
  assert.ok(pollCalls >= 2)
  assert.equal(pollIfNoneMatch, null)
  assert.equal(desk.getDesk().state.items[0].title, 'Initial Title')
})

test('11. client/util.js renderMarkdown handles symbol language names (c++) and 4-backtick nested fences', () => {
  const cppMd = '```c++\nint main() { return 0; }\n```\n\n## Next Heading\n\nImportant paragraph.'
  const cppHtml = renderMarkdown(cppMd)
  assert.ok(cppHtml.includes('<pre data-lang="c++"><code>int main() { return 0; }</code></pre>'), cppHtml)
  assert.ok(cppHtml.includes('<h2>Next Heading</h2>'), cppHtml)
  assert.ok(cppHtml.includes('<p>Important paragraph.</p>'), cppHtml)

  const nestedMd = '````markdown\nExample:\n```js\nconst x = 1\n```\nStill inside\n````\n\nAfter fence.'
  const nestedHtml = renderMarkdown(nestedMd)
  assert.ok(nestedHtml.includes('<pre data-lang="markdown"><code>Example:\n```js\nconst x = 1\n```\nStill inside</code></pre>'), nestedHtml)
  assert.ok(nestedHtml.includes('<p>After fence.</p>'), nestedHtml)
})
