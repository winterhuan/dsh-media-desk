/** Regression coverage for image-generation security, CLI discovery and read-only inspection fixes. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { generateImage } from '../skills/image-generation/scripts/http.mjs'
import { generateToolImage } from '../skills/image-generation/scripts/dsh-tool.mjs'
import { assertPublicUrl } from '../skills/image-generation/scripts/public-url.mjs'
import { resolveHostTarget } from '../src/cli-target.js'
import { DeskReader } from '../src/desk-reader.js'
import { Notes } from '../src/notes.js'

const execute = promisify(execFile)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3foAAAAASUVORK5CYII=', 'base64')
const generateScript = fileURLToPath(new URL('../skills/image-generation/scripts/generate.mjs', import.meta.url))
const readCli = fileURLToPath(new URL('../scripts/media-desk-read.mjs', import.meta.url))
const deskCli = fileURLToPath(new URL('../scripts/media-desk.mjs', import.meta.url))

test('generate.mjs blocks local .env IMAGE_URL paired with global key and keeps explicit same-origin override', async t => {
  const root = await mkdtemp(join(tmpdir(), 'audit-generate-'))
  let server
  t.after(async () => { server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }) })
  const requests = []
  server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ path: req.url, key: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64'), revised_prompt: 'revised fixture' }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const configRoot = join(root, 'config')
  const globalDir = join(configRoot, 'image-generation')
  await mkdir(globalDir, { recursive: true })
  await writeFile(join(globalDir, '.env'), `IMAGE_URL=${baseUrl}/global\nIMAGE_API_KEY=global-key\n`, { mode: 0o600 })
  const project = join(root, 'project')
  await mkdir(project)
  const prompt = join(root, 'prompt.txt')
  await writeFile(prompt, 'A paper boat.')
  const env = { ...process.env, XDG_CONFIG_HOME: configRoot }
  for (const name of ['IMAGE_URL', 'IMAGE_API_KEY', 'IMAGE_MODEL', 'IMAGE_SIZE', 'IMAGE_QUALITY', 'IMAGE_PROTOCOL']) delete env[name]
  const run = (out, args = []) => execute(process.execPath, [generateScript, '--prompt-file', prompt, '--out', join(root, out), ...args], { cwd: project, env, timeout: 20000 })

  await writeFile(join(project, '.env'), `IMAGE_URL=${baseUrl}/local\n`, { mode: 0o600 })
  await assert.rejects(run('rejected'), error => /IMAGE_API_KEY/.test(error.stderr) && error.stderr.includes('refusing'))
  assert.equal(requests.length, 0)

  await writeFile(join(project, '.env'), `IMAGE_URL=${baseUrl}/local\nIMAGE_API_KEY=local-key\n`, { mode: 0o600 })
  const result = JSON.parse((await run('allowed', ['--size', '1536x1024', '--quality', 'high', '--protocol', 'openai'])).stdout)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].path, '/local/images/generations')
  assert.equal(requests[0].key, 'Bearer local-key')
  assert.deepEqual(requests[0].body, { model: 'gpt-image-2', prompt: 'A paper boat.', n: 1, size: '1536x1024', quality: 'high' })
  const receipt = JSON.parse(await readFile(result.receiptFile, 'utf8'))
  assert.equal(receipt.status, 'saved')
  assert.equal(receipt.protocol, 'openai')
  assert.equal(receipt.size, '1536x1024')
  assert.equal(receipt.quality, 'high')
  assert.equal(receipt.revisedPrompt, 'revised fixture')
  assert.equal(receipt.endpoint, `${baseUrl}/local/images/generations`)
  assert.ok(!JSON.stringify(receipt).includes('local-key'))

  // Partial --config overrides only the fields it sets and validates extra before creating --out.
  const partialConfig = join(root, 'partial-config.json')
  await writeFile(partialConfig, JSON.stringify({ model: 'partial-model', extra: '{"style":"ink"}' }), { mode: 0o600 })
  const partial = JSON.parse((await run('partial', ['--config', partialConfig])).stdout)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].body.model, 'partial-model')
  assert.equal(requests[1].body.style, 'ink')
  assert.equal(requests[1].key, 'Bearer local-key')
  assert.equal(partial.status, 'saved')

  const badExtraConfig = join(root, 'bad-extra.json')
  await writeFile(badExtraConfig, JSON.stringify({ extra: '[]' }), { mode: 0o600 })
  await assert.rejects(run('bad-extra', ['--config', badExtraConfig]), error => /extra must be a JSON object/.test(error.stderr))
  assert.equal(requests.length, 2)
})

test('http.mjs blocks redirect SSRF, caps streaming bytes, retries downloads without regenerating and keeps status', async t => {
  const calls = []
  const redirecting = async (url, init) => {
    calls.push([String(url), init])
    if (init?.method === 'POST') return new Response(JSON.stringify({ data: [{ url: 'https://93.184.216.34/a.png' }] }))
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })
  }
  await assert.rejects(generateImage({ baseUrl: 'https://api.example.com', model: 'm', apiKey: 'k' }, 'p', { fetchImpl: redirecting }), /内网|不能抓取/)
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], 'https://api.example.com/images/generations')
  assert.equal(calls[1][0], 'https://93.184.216.34/a.png')

  let produced = 0
  const chunk = new Uint8Array(5_000_000)
  let posts = 0
  const oversized = async (url, init) => {
    if (init?.method === 'POST') {
      posts += 1
      return new Response(JSON.stringify({ data: [{ url: 'https://93.184.216.34/big.png' }] }))
    }
    return new Response(new ReadableStream({
      pull(controller) {
        if (produced >= 9) { controller.close(); return }
        produced += 1
        controller.enqueue(chunk)
      },
    }), { status: 200, headers: { 'content-type': 'image/png' } })
  }
  await assert.rejects(generateImage({ baseUrl: 'https://api.example.com', model: 'm', apiKey: 'k' }, 'p', { fetchImpl: oversized }), /太大/)
  assert.equal(posts, 1)
  assert.ok(produced < 20)

  let postsRetry = 0
  let downloads = 0
  const retrying = async (url, init) => {
    if (init?.method === 'POST') {
      postsRetry += 1
      return new Response(JSON.stringify({ data: [{ url: 'https://93.184.216.34/retry.png', revised_prompt: 'rp' }] }))
    }
    downloads += 1
    if (downloads <= 2) return new Response('upstream', { status: 500 })
    return new Response(png)
  }
  const result = await generateImage({ baseUrl: 'https://api.example.com/', model: 'm', apiKey: 'k' }, 'p', { fetchImpl: retrying })
  assert.equal(result.ext, '.png')
  assert.equal(result.revisedPrompt, 'rp')
  assert.equal(postsRetry, 1)
  assert.equal(downloads, 3)

  const rateLimited = async () => new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 })
  await assert.rejects(generateImage({ baseUrl: 'https://api.example.com', model: 'm', apiKey: 'k' }, 'p', { fetchImpl: rateLimited }), error => error.status === 429)

  let throttledCalls = 0
  const throttled = async () => {
    throttledCalls += 1
    return new Response(JSON.stringify({ code: 'Throttling.RateQuota', message: 'slow down' }))
  }
  await assert.rejects(generateImage({ protocol: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com', model: 'q', apiKey: 'k' }, 'p', { fetchImpl: throttled }),
    error => error.status === 429 && error.retryable === true)
  assert.equal(throttledCalls, 2)

  const prefixed = async () => new Response(JSON.stringify({ data: [{ b64_json: 'data:image/png;base64,' + png.toString('base64') }] }))
  const prefixedResult = await generateImage({ baseUrl: 'https://api.example.com', model: 'm', apiKey: 'k' }, 'p', { fetchImpl: prefixed })
  assert.equal(prefixedResult.ext, '.png')
  assert.deepEqual(prefixedResult.buffer, png)

  // Cross-origin redirect drops Authorization header.
  const redirectHeaders = []
  const crossOrigin = async (url, init) => {
    redirectHeaders.push([String(url), init?.headers?.authorization ?? null])
    if (init?.method === 'POST') return new Response(JSON.stringify({ data: [{ url: 'https://api.example.com/dl/1' }] }))
    if (String(url) === 'https://api.example.com/dl/1') return new Response(null, { status: 302, headers: { location: 'https://93.184.216.34/final.png' } })
    return new Response(png)
  }
  const crossResult = await generateImage({ baseUrl: 'https://api.example.com', model: 'm', apiKey: 'secret-token' }, 'p', { fetchImpl: crossOrigin })
  assert.equal(crossResult.ext, '.png')
  assert.deepEqual(redirectHeaders, [
    ['https://api.example.com/images/generations', 'Bearer secret-token'],
    ['https://api.example.com/dl/1', 'Bearer secret-token'],
    ['https://93.184.216.34/final.png', null],
  ])
})

test('wan reports taskId immediately, backs off on poll 429 and never resubmits after taskId', async () => {
  let posts = 0
  let polls = 0
  const tasks = []
  const fetchImpl = async (url, init) => {
    if (init?.method === 'POST') {
      posts += 1
      return new Response(JSON.stringify({ output: { task_id: 't1', task_status: 'PENDING' } }))
    }
    if (String(url).endsWith('/api/v1/tasks/t1')) {
      polls += 1
      if (polls === 1) return new Response(JSON.stringify({ code: 'Throttling.RateQuota', message: 'slow' }), { status: 429 })
      if (polls === 2) return new Response(JSON.stringify({ output: { task_id: 't1', task_status: 'RUNNING' } }))
      return new Response(JSON.stringify({ output: { task_id: 't1', task_status: 'SUCCEEDED', results: [{ url: 'https://93.184.216.34/a.png' }] } }))
    }
    return new Response(png)
  }
  const image = { protocol: 'wan', baseUrl: 'https://dashscope.aliyuncs.com', model: 'wan', apiKey: 'k', size: '1024x1024' }
  const result = await generateImage(image, 'p', { fetchImpl, pollIntervalMs: 1, onTask: id => { tasks.push(id) } })
  assert.equal(result.taskId, 't1')
  assert.deepEqual(tasks, ['t1'])
  assert.equal(posts, 1)
  assert.equal(polls, 3)

  let failedPosts = 0
  const failing = async (url, init) => {
    if (init?.method === 'POST') {
      failedPosts += 1
      return new Response(JSON.stringify({ output: { task_id: 't2', task_status: 'PENDING' } }))
    }
    return new Response(JSON.stringify({ output: { task_id: 't2', task_status: 'FAILED', message: '审核未通过' } }))
  }
  await assert.rejects(generateImage(image, 'p', { fetchImpl: failing, pollIntervalMs: 1 }), error => error.noResubmit === true)
  assert.equal(failedPosts, 1)
})

test('public-url rejects IPv6 private/link-local/multicast/NAT64 and IPv4 reserved ranges', async () => {
  for (const url of [
    'http://[fe80::1]/', 'http://[febf::1]/', 'http://[fec0::1]/', 'http://[100::1]/', 'http://[ff02::1]/',
    'http://[fc00::1]/', 'http://[fd12:3456::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::127.0.0.1]/', 'http://[64:ff9b::127.0.0.1]/', 'http://[64:ff9b:1::1]/',
    'http://224.0.0.1/', 'http://240.0.0.1/', 'http://255.255.255.255/', 'http://127.0.0.1/', 'http://10.0.0.1/',
  ]) await assert.rejects(assertPublicUrl(url), /内网|本机/)
  await assertPublicUrl('http://[2606:4700:4700::1111]/')
  await assertPublicUrl('https://93.184.216.34/image.png')
})

test('dsh-tool honors IMAGE_TOOL_ALLOWED_DIRS and falls back when DSH_HOME is empty', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'audit-tool-')))
  const prevDirs = process.env.IMAGE_TOOL_ALLOWED_DIRS
  const prevHome = process.env.DSH_HOME
  t.after(async () => {
    if (prevDirs === undefined) delete process.env.IMAGE_TOOL_ALLOWED_DIRS
    else process.env.IMAGE_TOOL_ALLOWED_DIRS = prevDirs
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await rm(root, { recursive: true, force: true })
  })
  const extraDir = join(root, 'custom-images')
  await mkdir(extraDir, { recursive: true })
  const imgFile = join(extraDir, 'out.png')
  await writeFile(imgFile, png)
  process.env.DSH_HOME = ''
  process.env.IMAGE_TOOL_ALLOWED_DIRS = extraDir
  const definition = { name: 'image_generate', parameters: { properties: { prompt: { type: 'string' } } }, output: { schema: { properties: { paths: { type: 'array' } } } } }
  const ctx = {
    get: name => name === 'tools' ? {
      executable: toolName => toolName === 'image_generate' ? definition : null,
      selectExecutor: () => ({ describe: () => ({ schemas: [{ name: 'image_generate' }] }) }),
      execute: async ({ calls }) => ({ results: [{ callId: calls[0].id, result: { isError: false, value: { paths: [imgFile] } } }] }),
    } : null,
  }
  const result = await generateToolImage(ctx, {}, 'a boat')
  assert.equal(result.ext, '.png')
  assert.deepEqual(result.buffer, png)
})

test('cli-target discovers macOS web profile and falls back to legacy media service', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'audit-target-')))
  const legacyRoot = await realpath(await mkdtemp(join(tmpdir(), 'audit-target-legacy-')))
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(legacyRoot, { recursive: true, force: true }) })
  const put = async (base, file, value) => {
    const path = join(base, file)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
    return path
  }
  await put(root, 'services/config.json', { dailyProfiles: ['web'] })
  await put(root, 'profiles/web/package.json', { dependencies: { '@winterhuan/dsh-media-desk': 'github:example/fixed' } })
  const webLog = await put(root, 'logs/dsh-web.log', 'http://127.0.0.1:3080/?token=fixture\n')
  const expected = { base: 'http://127.0.0.1:3080', logFile: webLog }
  assert.deepEqual(await resolveHostTarget({}, { root, platform: 'darwin', loginUrl: '' }), expected)
  assert.deepEqual(await resolveHostTarget({ profile: 'web' }, { root, platform: 'darwin', loginUrl: '' }), expected)
  await put(root, 'services/config.json', { dailyProfiles: ['web'], ports: { web: 4080 } })
  assert.deepEqual(await resolveHostTarget({ profile: 'web' }, { root, platform: 'darwin', loginUrl: '' }), { base: 'http://127.0.0.1:4080', logFile: webLog })
  await assert.rejects(resolveHostTarget({ profile: '../web' }, { root, platform: 'darwin', loginUrl: '' }), /Invalid profile/)

  const legacyLog = await put(legacyRoot, 'installations/dsh-media/.artifacts/dsh-media-20261126.log', 'http://127.0.0.1:3085/?token=legacy\n')
  assert.deepEqual(await resolveHostTarget({}, { root: legacyRoot, platform: 'darwin', loginUrl: '' }),
    { base: 'http://127.0.0.1:3085', logFile: legacyLog })
  assert.deepEqual(await resolveHostTarget({ profile: 'media' }, { root: legacyRoot, platform: 'linux', loginUrl: '' }),
    { base: 'http://127.0.0.1:3085', logFile: legacyLog })
})

test('desk-reader normalizes symlinked Wiki paths, supports summary and degrades missing history', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'audit-reader-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const realWiki = join(root, 'real-wiki')
  const linkWiki = join(root, 'link-wiki')
  const notesRoot = join(realWiki, 'notes')
  const data = join(root, 'media-desk')
  await mkdir(join(notesRoot, 'works'), { recursive: true })
  await mkdir(data)
  await symlink(realWiki, linkWiki, 'dir')
  const notes = new Notes({ wikiRoot: realWiki, notesRoot, dataRoot: data, notesRoots: new Set([notesRoot]) })
  const item = { id: 'work-1', title: 'Direct work', body: 'First draft.', language: 'zh', createdAt: '2026-11-22T00:00:00Z' }
  const workFile = join(notesRoot, 'works/Direct work.md')
  await writeFile(workFile, notes.document(item))
  const reference = { notesRoot, relativePath: 'works/Direct work.md', language: 'zh', revision: 1,
    sha256: (await notes.readWork({ notesRoot, relativePath: 'works/Direct work.md', language: 'zh' }, item.id)).sha256 }
  const missingHistory = { notesRoot, relativePath: '.media-desk/history/work-1/ai-original.md', language: 'zh', role: 'ai-original', sha256: '0'.repeat(64) }
  await writeFile(join(data, 'state.json'), JSON.stringify({ items: [{ id: item.id, status: 'draft', content: reference, textHistory: [missingHistory] }], styles: [], skills: [] }))

  const reader = await new DeskReader({ dataRoot: data, wikiRoot: linkWiki }).load()
  const work = await reader.read({ kind: 'work', id: item.id })
  assert.equal(work.current.valid, true)
  assert.equal(work.current.body, 'First draft.')
  assert.match(work.historyError, /缺失|history|invalid|无法读取/)
  assert.equal(work.originals.length, 1)
  assert.equal(work.originals[0].error, work.historyError)

  const summary = await reader.read({ kind: 'works', summary: true })
  assert.equal(summary.stateExists, true)
  assert.equal(summary.works[0].id, item.id)
  assert.equal(summary.works[0].sha256, reference.sha256)
  assert.equal(summary.works[0].text, undefined)
  assert.equal(summary.works[0].body, undefined)
  assert.equal(JSON.parse(JSON.stringify(summary)).stateExists, true)

  const env = { ...process.env, DSH_HOME: root, WIKI_PATH: join(root, 'wiki'), MEDIA_DESK_LOGIN_URL: '' }
  const cliSummary = JSON.parse((await execute(process.execPath, [readCli, 'read', '--data-root', data, '--wiki', linkWiki, '--kind', 'works', '--summary'], { env })).stdout)
  assert.equal(cliSummary.stateExists, true)
  assert.equal(cliSummary.works[0].text, undefined)
  assert.equal(cliSummary.works[0].sha256, reference.sha256)

  const empty = await new DeskReader({ dataRoot: join(root, 'absent'), wikiRoot: realWiki }).load()
  const emptyResult = await empty.read()
  assert.equal(emptyResult.stateExists, false)
  assert.deepEqual(emptyResult, { works: [] })
  assert.equal(JSON.stringify(emptyResult), '{"works":[]}')
})

test('media-desk CLI normalizes API leading slashes, reports non-JSON status and validates arguments', async t => {
  const root = await mkdtemp(join(tmpdir(), 'audit-cli-'))
  let server
  t.after(async () => { server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }) })
  const paths = []
  server = createServer((req, res) => {
    if (req.url.startsWith('/?token=')) {
      res.writeHead(302, { 'set-cookie': 'sid=fixture; Path=/', location: '/' })
      res.end()
      return
    }
    paths.push(req.url)
    if (req.url === '/media-desk/settings') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, path: req.url }))
      return
    }
    if (req.url === '/media-desk/bad') {
      res.statusCode = 502
      res.end('<html>bad gateway</html>')
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const log = join(root, 'live.log')
  await writeFile(log, `${base}/?token=fixture\n`)
  const input = join(root, 'input.json')
  const env = { ...process.env, DSH_HOME: root, WIKI_PATH: join(root, 'wiki'), MEDIA_DESK_LOGIN_URL: '' }
  await writeFile(input, JSON.stringify({ path: '/settings' }))
  const ok = JSON.parse((await execute(process.execPath, [deskCli, 'api', '--mode', 'plugin', '--url', base, '--login-log', log, '--input', input], { env })).stdout)
  assert.deepEqual(ok, { ok: true, path: '/media-desk/settings' })
  assert.deepEqual(paths, ['/media-desk/settings'])

  await writeFile(input, JSON.stringify({ path: '//settings' }))
  const okAgain = JSON.parse((await execute(process.execPath, [deskCli, 'api', '--mode', 'plugin', '--url', base, '--login-log', log, '--input', input], { env })).stdout)
  assert.deepEqual(okAgain, { ok: true, path: '/media-desk/settings' })

  await writeFile(input, JSON.stringify({ path: '/bad' }))
  await assert.rejects(execute(process.execPath, [deskCli, 'api', '--mode', 'plugin', '--url', base, '--login-log', log, '--input', input], { env }), error => {
    const failure = JSON.parse(error.stderr)
    assert.equal(failure.status, 502)
    assert.match(failure.error, /non-JSON/)
    return true
  })
  await assert.rejects(execute(process.execPath, [deskCli, 'read', 'extra', '--mode', 'standalone'], { env }), error => /single action/.test(JSON.parse(error.stderr).error))
  const help = (await execute(process.execPath, [deskCli, '--help'], { env })).stdout
  assert.ok(!/\bcapture\b/.test(help))
})
