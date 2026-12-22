#!/usr/bin/env node
/** Standalone HTTP image entry; a fresh result directory retains the request status and returned bytes. */
import { parseArgs, parseEnv } from 'node:util'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { generateImage, bailianEndpoint, wanSubmitEndpoint } from './http.mjs'

const { values } = parseArgs({ options: {
  config: { type: 'string' }, 'dotenv': { type: 'string' }, model: { type: 'string' },
  size: { type: 'string' }, quality: { type: 'string' }, protocol: { type: 'string' },
  'prompt-file': { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean' },
} })
if (values.help) {
  console.log('image-generation [--dotenv <.env>] [--model <model>] [--size <size>] [--quality <quality>] [--protocol openai|bailian|wan] [--config <private-config.json>] --prompt-file <prompt.txt> --out <new-result-directory>\nDefault: IMAGE_URL and IMAGE_API_KEY from ~/.config/image-generation/.env (or XDG_CONFIG_HOME/image-generation/.env). Project .env or --dotenv overrides global values; exported environment takes precedence. A local .env that sets IMAGE_URL without IMAGE_API_KEY is refused so it cannot pair with the global key; provide both in .env or pass --dotenv explicitly. IMAGE_MODEL or --model selects the model (default gpt-image-2); IMAGE_SIZE/--size, IMAGE_QUALITY/--quality and IMAGE_PROTOCOL/--protocol are also supported. Explicit config overrides only the fields it sets: baseUrl, protocol? (openai/bailian/wan), model?, size?, quality?, extra?, apiKeyEnv? (default IMAGE_GENERATION_API_KEY) or private apiKey. No DSH or Media Desk dependency.')
} else {
  let receipt, directory, apiKey
  const controller = new AbortController()
  let interrupted = null
  const onSigint = () => { if (!interrupted) { interrupted = 'SIGINT'; controller.abort(new Error('Interrupted by SIGINT')) } }
  const onSigterm = () => { if (!interrupted) { interrupted = 'SIGTERM'; controller.abort(new Error('Interrupted by SIGTERM')) } }
  process.once('SIGINT', onSigint)
  process.once('SIGTERM', onSigterm)
  try {
    if (!values['prompt-file'] || !values.out) throw new Error('Provide --prompt-file and --out')
    const globalEnvFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'image-generation', '.env')
    const projectEnvFile = resolve(values['dotenv'] || '.env')
    let globalEnv = {}
    let projectEnv = {}
    try { globalEnv = parseEnv(await readFile(globalEnvFile, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Cannot read image environment file: ' + globalEnvFile)
    }
    try { projectEnv = parseEnv(await readFile(projectEnvFile, 'utf8')) } catch (error) {
      if (values['dotenv'] || error.code !== 'ENOENT') throw new Error('Cannot read image environment file: ' + projectEnvFile)
    }
    let config = {}
    if (values.config) {
      const rawConfig = await readFile(resolve(values.config), 'utf8')
      try { config = JSON.parse(rawConfig) } catch { throw new Error('Image configuration must be valid JSON') }
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Image configuration must be valid JSON')
    }
    // A local .env may override the global endpoint only with its own API key, never paired with a global or shell key.
    const endpointFromLocalDotenv = !values['dotenv'] && !config.baseUrl && !process.env.IMAGE_URL && Boolean(projectEnv.IMAGE_URL)
    const hasConfigKey = config.apiKeyEnv !== undefined || config.apiKey !== undefined
    if (endpointFromLocalDotenv && !projectEnv.IMAGE_API_KEY && !hasConfigKey) {
      throw new Error('Local .env provides IMAGE_URL without IMAGE_API_KEY; refusing to pair it with a global or ambient IMAGE_API_KEY. Provide IMAGE_API_KEY in .env or pass --dotenv explicitly.')
    }
    const nonEmpty = source => Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ''))
    const env = { ...nonEmpty(globalEnv), ...nonEmpty(projectEnv), ...nonEmpty(process.env) }
    const prompt = (await readFile(resolve(values['prompt-file']), 'utf8')).trim()
    const protocol = String(values.protocol || config.protocol || env.IMAGE_PROTOCOL || 'openai').trim().toLowerCase()
    if (!['openai', 'bailian', 'wan'].includes(protocol)) throw new Error('protocol must be openai, bailian or wan')
    const configApiKey = config.apiKeyEnv ? env[config.apiKeyEnv] || config.apiKey : config.apiKey
    const fallbackApiKey = endpointFromLocalDotenv
      ? projectEnv.IMAGE_API_KEY
      : (values.config ? (env.IMAGE_GENERATION_API_KEY || env.IMAGE_API_KEY) : env.IMAGE_API_KEY)
    const image = { ...config,
      protocol,
      baseUrl: config.baseUrl || env.IMAGE_URL,
      apiKey: hasConfigKey ? configApiKey : fallbackApiKey,
      model: values.model || config.model || env.IMAGE_MODEL || 'gpt-image-2',
      size: values.size || config.size || env.IMAGE_SIZE || '',
      quality: values.quality || config.quality || env.IMAGE_QUALITY || '' }
    apiKey = image.apiKey
    if (!image.baseUrl || !image.model || !image.apiKey || !prompt || prompt.length > 20000) throw new Error('Provide IMAGE_URL and IMAGE_API_KEY (or an explicit config), and a prompt of 1–20000 characters')
    if (image.extra !== undefined && image.extra !== null && image.extra !== '') {
      let parsed
      try { parsed = typeof image.extra === 'string' ? JSON.parse(image.extra) : image.extra } catch { throw new Error('Image configuration extra must be valid JSON') }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Image configuration extra must be a JSON object')
    }
    const url = new URL(image.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTP(S) endpoint without embedded credentials, query or fragment')
    image.baseUrl = image.baseUrl.replace(/\/+$/, '').replace(/\/images\/generations$/, '')
    const rawEndpoint = protocol === 'bailian' ? bailianEndpoint(image.baseUrl) : protocol === 'wan' ? wanSubmitEndpoint(image.baseUrl) : `${image.baseUrl}/images/generations`
    const endpoint = apiKey ? rawEndpoint.split(apiKey).join('***') : rawEndpoint
    directory = resolve(values.out)
    await mkdir(directory, { mode: 0o700 })
    receipt = { id: randomUUID(), status: 'prepared', channel: 'http', model: image.model, protocol,
      size: image.size, quality: image.quality, endpoint,
      promptSha256: createHash('sha256').update(prompt).digest('hex'), createdAt: new Date().toISOString() }
    await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 })
    const { buffer, ext, revisedPrompt, taskId } = await generateImage(image, prompt, {
      signal: controller.signal,
      onTask: async id => {
        if (!receipt) return
        receipt.taskId = id
        try { await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 }) } catch {}
      },
    })
    if (interrupted) throw new Error('Interrupted by ' + interrupted)
    const file = join(directory, 'image' + ext)
    receipt.status = 'received'
    if (revisedPrompt !== undefined) receipt.revisedPrompt = revisedPrompt
    if (taskId !== undefined) receipt.taskId = taskId
    await writeFile(file, buffer, { flag: 'wx', mode: 0o600 })
    Object.assign(receipt, { status: 'saved', file, sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length })
    let receiptError = null
    try {
      await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 })
    } catch (error) {
      receiptError = apiKey ? String(error.message).split(apiKey).join('***') : String(error.message)
      receipt.receiptError = receiptError
    }
    console.log(JSON.stringify({ file, receiptFile: join(directory, 'receipt.json'), model: image.model, status: 'saved', ...(receiptError ? { receiptError } : {}) }))
  } catch (error) {
    const message = apiKey ? String(error.message).split(apiKey).join('***') : error.message
    if (receipt) {
      if (interrupted && receipt.status !== 'saved') {
        receipt.status = 'interrupted'
        receipt.error = 'Interrupted by ' + interrupted
      } else {
        receipt.status = ['received', 'saved'].includes(receipt.status) ? 'save-failed' : 'uncertain'
        receipt.error = message
      }
      try { await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 }) } catch {}
    }
    console.error(JSON.stringify({ error: interrupted ? 'Interrupted by ' + interrupted : message, ...(receipt ? { receiptFile: join(directory, 'receipt.json'), status: receipt.status } : {}) }))
    process.exitCode = interrupted === 'SIGTERM' ? 143 : interrupted ? 130 : 1
  } finally {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
  }
}
