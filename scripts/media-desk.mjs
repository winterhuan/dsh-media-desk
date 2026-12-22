#!/usr/bin/env node
/** Execute Media Desk actions using a running Host or its offline storage kernel. */
import { parseArgs } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, writeFile, readdir, stat, unlink } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { WriteOwner } from '../src/write-owner.js'
import { Store } from '../src/store.js'
import { Notes } from '../src/notes.js'
import { Settings, imageReady } from '../src/settings.js'
import { Producer } from '../src/produce.js'
import { MediaFiles } from '../src/media-files.js'
import { SkillDesk } from '../src/skill-desk.js'
import { generateImage } from '../src/images.js'
import { exportSkill } from '../src/learn.js'
import { withLang } from '../src/i18n.js'
import { readLoginUrl, resolveHostTarget } from '../src/cli-target.js'

async function loginUrl(base, logFile) {
  if (logFile) return readLoginUrl(logFile, base)
  if (process.env.MEDIA_DESK_LOGIN_URL) return process.env.MEDIA_DESK_LOGIN_URL
  return null
}

async function connect(base, logFile, language, timeout) {
  const login = await loginUrl(base, logFile)
  if (!login) return null
  if (new URL(login).origin !== new URL(base).origin) throw new Error('Login URL belongs to a different Host')
  const response = await fetch(login, { redirect: 'manual', signal: AbortSignal.timeout(Math.min(timeout, 5000)) })
  if (![302, 303].includes(response.status)) throw new Error('Host login failed; refresh the live login log')
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  if (!cookie) throw new Error('Host login did not issue a session cookie')
  return async (path, args) => {
    const result = await fetch(base + '/media-desk/' + String(path).replace(/^\/+/, ''), { method: args === undefined ? 'GET' : 'POST',
      headers: { cookie, origin: base, 'content-type': 'application/json', 'x-media-desk-lang': language },
      ...(args === undefined ? {} : { body: JSON.stringify(args) }), signal: AbortSignal.timeout(timeout) })
    const raw = await result.text()
    let body = null
    try { body = raw ? JSON.parse(raw) : null } catch {
      const error = new Error('Host returned a non-JSON response (HTTP ' + result.status + ')')
      error.status = result.status
      throw error
    }
    if (!result.ok) throw Object.assign(new Error(body?.error ?? 'Host request failed'), { code: body?.code, pendingId: body?.pendingId, status: result.status })
    return body
  }
}

async function cleanupResultFiles() {
  const directory = tmpdir()
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  let entries
  try { entries = await readdir(directory, { withFileTypes: true }) } catch { return }
  await Promise.all(entries.map(async entry => {
    if (!entry.isFile() || !/^media-desk-result-.*\.json$/.test(entry.name)) return
    const file = join(directory, entry.name)
    try {
      const info = await stat(file)
      if (info.mtimeMs < cutoff) await unlink(file)
    } catch {}
  }))
}

async function offline(home, wiki, action, args) {
  const owner = new WriteOwner(join(home, 'media-desk'), wiki)
  const timeout = setTimeout(() => owner.controller.abort(), 5000)
  let producer
  try {
    await owner.acquire()
    clearTimeout(timeout)
    const store = new Store(owner.dataRoot, owner)
    store.notes = new Notes(owner)
    store.syncDerivedSkill = state => exportSkill(state, home, { existingOnly: true })
    await store.notes.init()
    await store.read()
    const settings = new Settings(store.root, owner, store)
    const mediaFiles = new MediaFiles(store)
    producer = new Producer({ store, settings, ready: saved => imageReady(saved, false), generate: generateImage })
    producer.media = mediaFiles
    const desk = new SkillDesk({ store, settings, producer, mediaFiles })
    const result = await desk.execute(action, args)
    while (producer.pending.size) await Promise.allSettled([...producer.pending])
    await owner.drain()
    return result
  } finally {
    clearTimeout(timeout)
    await producer?.close()
    owner.beginShutdown()
    await owner.drain()
    await owner.release()
  }
}

/** @param {string[]} argv - CLI arguments. @returns {Promise<void>} Writes a bounded result or a private result-file reference. */
export async function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    mode: { type: 'string', default: 'auto' }, home: { type: 'string' }, wiki: { type: 'string' },
    url: { type: 'string' }, profile: { type: 'string' }, 'login-log': { type: 'string' },
    input: { type: 'string' }, out: { type: 'string' }, lang: { type: 'string', default: 'zh' },
    timeout: { type: 'string', default: '120000' }, help: { type: 'boolean' },
  } })
  if (values.help || !positionals.length) {
    console.log('media-desk <action> --input <JSON-file> [--mode auto|standalone|plugin] [--home <DSH_HOME>] [--wiki <Wiki>] [--profile <name>] [--timeout <ms>] [--out <result-file>]\nActions: read begin commit ops rules style cancel asset redraw revise upload export insights settings validate manuscript voice-export recovery retry version resolve register language migrate\nplugin-only: api (input: {path, body?}); credentials come from the live login log or MEDIA_DESK_LOGIN_URL.')
    return
  }
  if (positionals.length !== 1) throw new Error('Provide a single action; unexpected argument: ' + positionals.slice(1).join(' '))
  if (!['auto', 'standalone', 'plugin'].includes(values.mode)) throw new Error('mode must be auto, standalone or plugin')
  const timeout = Number(values.timeout)
  if (!Number.isSafeInteger(timeout) || timeout < 1) throw new Error('--timeout must be a positive integer in milliseconds')
  let args = values.input ? JSON.parse(await readFile(resolve(values.input), 'utf8')) : {}
  const home = resolve(values.home ?? (process.env.DSH_HOME || join(homedir(), '.dsh')))
  const wiki = resolve(values.wiki ?? (process.env.WIKI_PATH || join(homedir(), 'wiki')))
  const action = positionals[0]
  let api
  // An explicit offline directory never falls through to a different running profile.
  if (values.mode !== 'standalone' && (!values.home && !values.wiki || values.mode === 'plugin' || values.url || values.profile || values['login-log'])) {
    const target = await resolveHostTarget(values)
    api = await connect(target.base, target.logFile, values.lang, timeout)
    if (!api) throw new Error('No live login URL found; set --login-log or MEDIA_DESK_LOGIN_URL. Offline use requires --mode standalone')
  }
  if (action === 'api') {
    if (!api) throw new Error('Native Session and Host-only actions require plugin mode')
    const apiPath = String(args.path ?? '').replace(/^\/+/, '')
    if (!/^[\w/-]+(?:\?[^#]*)?$/.test(apiPath) || apiPath.includes('..')) throw new Error('Invalid API path')
    args = { ...args, path: apiPath }
  }
  if (['asset', 'upload'].includes(action) && typeof args.file === 'string' && args.file) args = { ...args, file: resolve(args.file) }
  if (!api) process.env.DSH_HOME = home
  const result = await withLang(values.lang, () => api ? (action === 'api' ? api(args.path, args.body) : api('skill', { action, args })) : offline(home, wiki, action, args))
  const text = JSON.stringify(result ?? { saved: true }, null, 2)
  if (values.out || text.length > 12000) {
    const file = resolve(values.out ?? join(tmpdir(), 'media-desk-result-' + randomUUID() + '.json'))
    await cleanupResultFiles()
    await writeFile(file, text, { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ resultFile: file, characters: text.length }))
  } else console.log(text)
}

function isMainModule() {
  if (!process.argv[1]) return false
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href } catch { return false }
}

if (isMainModule()) {
  main().catch(error => {
    console.error(JSON.stringify({ error: error.message, code: error.code, pendingId: error.pendingId, ...(error.status !== undefined ? { status: error.status } : {}) }))
    process.exitCode = 1
  })
}
