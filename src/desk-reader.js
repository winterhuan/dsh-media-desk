/** Read current Notes bytes and registration without Store hydration or filesystem writes. */
import { readFile, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Notes } from './notes.js'
import { discoverRuleFiles, validateRuleProposal } from './rule-files.js'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function canonicalPath(path) {
  const absolute = resolve(path)
  try { return await realpath(absolute) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const parent = dirname(absolute)
    if (parent === absolute) return absolute
    return join(await canonicalPath(parent), basename(absolute))
  }
}

function inside(root, target) {
  const rel = relative(root, target)
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel)
}

function attachState(result, stateExists, force = false) {
  Object.defineProperty(result, 'stateExists', { value: stateExists, enumerable: false, configurable: true })
  Object.defineProperty(result, 'toJSON', {
    enumerable: false,
    configurable: true,
    value() {
      const plain = {}
      for (const [key, value] of Object.entries(this)) plain[key] = value
      if (this.stateExists || force) plain.stateExists = this.stateExists
      return plain
    },
  })
  return result
}

/** Read-only access to the plugin's registration and the Agent's editable files. */
export class DeskReader {
  /** @param {object} options - Existing dataRoot and wikiRoot; neither directory is created. */
  constructor({ dataRoot, wikiRoot }) {
    this.dataRoot = resolve(dataRoot)
    this.wikiRoot = resolve(wikiRoot)
  }

  async load() {
    let stateExists = true
    try { this.state = JSON.parse(await readFile(join(this.dataRoot, 'state.json'), 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      stateExists = false
      this.state = { items: [], styles: [], skills: [], metrics: [], accounts: [], people: [], angles: [] }
    }
    this.stateExists = stateExists
    this.wikiRoot = await canonicalPath(this.wikiRoot)
    this.files = []
    const add = (reference, id, kind, workId) => { if (reference) this.files.push({ reference, id, kind, workId }) }
    for (const row of this.state.items ?? []) {
      for (const work of [row, ...Object.values(row.otherLang ?? {})]) add(work.content, row.id, 'work')
      add(row.materialContent, row.id, 'material')
      add(row.sourceContent, row.sourceContent?.id, 'source', row.id)
    }
    for (const row of this.state.styles ?? []) {
      add(row.content, row.id, 'style')
      add(row.sampleContent, row.id + '-samples', 'material')
    }
    for (const row of this.state.skills ?? []) add(row.content, row.id, 'rule')
    add(this.state.voice?.content, 'personal-voice', 'voice')
    const root = await canonicalPath(join(this.wikiRoot, 'notes'))
    const canonicalRoots = new Set([root])
    for (const file of this.files) canonicalRoots.add(await canonicalPath(file.reference.notesRoot))
    this.canonicalRoots = [...canonicalRoots]
    for (const file of this.files) file.canonicalPath = resolve(await canonicalPath(file.reference.notesRoot), file.reference.relativePath)
    this.notes = new Notes({ dataRoot: this.dataRoot, wikiRoot: this.wikiRoot, notesRoot: root, notesRoots: canonicalRoots })
    return this
  }

  async file(path, expectedSha256) {
    const absolute = resolve(path)
    const canonicalDirectory = await canonicalPath(dirname(absolute))
    const candidate = join(canonicalDirectory, basename(absolute))
    const registered = this.files.find(file => file.canonicalPath === candidate)
    let reference = registered?.reference
    if (!reference) {
      const root = this.canonicalRoots.find(root => inside(root, candidate))
      if (!root) throw new Error('File must be inside a configured or registered Notes directory')
      reference = { notesRoot: root, relativePath: relative(root, candidate).split(sep).join('/') }
    } else {
      const canonicalRoot = await canonicalPath(reference.notesRoot)
      if (canonicalRoot !== reference.notesRoot) reference = { ...reference, notesRoot: canonicalRoot }
    }
    let bytes
    try {
      bytes = await this.notes.readBytes(reference)
      const { metadata } = this.notes.decode(bytes)
      const kind = registered?.kind ?? metadata.kind
      const id = registered?.id ?? metadata.id
      if (typeof id !== 'string' || !id) throw new Error('File metadata requires a nonempty id')
      if (kind === 'source') {
        if (metadata.format !== 1 || metadata.kind !== 'material' || metadata.id !== id || metadata.workId !== registered.workId
          || reference.relativePath !== this.notes.managedPath('material', id)) throw new Error('Retained source metadata does not match registration')
      } else if (kind === 'work') {
        if (!/^works\/[^/]+\.md$/.test(reference.relativePath)) throw new Error('Work file must be in notes/works')
        if (!registered) {
          reference.language = metadata.language
          if (typeof metadata.language !== 'string' || !metadata.language) throw new Error('Work metadata requires a language')
        }
      } else if (reference.relativePath !== this.notes.managedPath(kind, id)) throw new Error('File path does not match its kind and id')
      const parsed = kind === 'source' ? this.notes.decode(bytes)
        : kind === 'work' ? this.notes.parse(bytes, reference, id) : this.notes.parseManaged(bytes, reference, id, kind)
      if (kind === 'rule' && !registered) validateRuleProposal(parsed.value)
      const sha256 = hash(bytes)
      const matches = (expectedSha256 === undefined || sha256 === expectedSha256)
        && (kind !== 'source' || sha256 === reference.sha256)
      return { file: candidate, registered: Boolean(registered), kind, id, sha256,
        ...(registered ? { registeredVersion: { revision: reference.revision, sha256: reference.sha256 }, changed: sha256 !== reference.sha256 } : {}),
        valid: matches, errors: matches ? [] : [{ code: 'notes/version-changed', message: 'File changed; read it again before editing' }],
        ...parsed, text: bytes.toString('utf8') }
    } catch (error) {
      return { file: candidate, registered: Boolean(registered), valid: false,
        ...(bytes ? { sha256: hash(bytes), text: bytes.toString('utf8') } : {}),
        errors: [{ code: error.code ?? 'notes/metadata-invalid', message: error.message }] }
    }
  }

  /** Read current bytes, immutable originals or bounded domain catalogs without accepting edits. */
  async read({ kind = 'works', id, file, summary = false } = {}) {
    if (file) return attachState(await this.file(file), this.stateExists, summary)
    if (kind === 'work') {
      const work = this.state.items?.find(row => row.id === id)
      if (!work) throw new Error('Work not found')
      if (!work.content) return attachState({ work, registered: false, originals: [] }, this.stateExists, summary)
      const current = await this.file(join(work.content.notesRoot, work.content.relativePath))
      const originals = []
      let historyError
      for (const ref of [work.production?.aiVersion, ...Object.values(work.drafts ?? {}).map(row => row.aiVersion),
        ...(work.textHistory ?? []).filter(row => row.role === 'ai-original')].filter(Boolean)) {
        if (originals.some(row => row.reference.sha256 === ref.sha256)) continue
        try { originals.push({ reference: ref, text: await this.notes.readFixed(ref, id) }) }
        catch (error) {
          historyError ??= error.message
          originals.push({ reference: ref, error: error.message })
        }
      }
      const source = work.sourceContent ? await this.file(join(work.sourceContent.notesRoot, work.sourceContent.relativePath)) : null
      return attachState({ work: { id: work.id, status: work.status, platform: work.platform, scheduledAt: work.scheduledAt }, current, originals, source,
        ...(historyError ? { historyError } : {}) }, this.stateExists, summary)
    }
    if (kind === 'works') {
      const works = await Promise.all((this.state.items ?? []).map(async row => {
        const base = { id: row.id, status: row.status, platform: row.platform, scheduledAt: row.scheduledAt }
        if (!row.content) return { ...base, title: row.title, registered: false }
        const current = await this.file(join(row.content.notesRoot, row.content.relativePath))
        if (!summary) return { ...base, ...current }
        return { ...base,
          file: current.file,
          registered: current.registered,
          valid: current.valid,
          ...(current.metadata?.title !== undefined ? { title: current.metadata.title } : {}),
          ...(current.metadata?.language !== undefined ? { language: current.metadata.language } : {}),
          ...(current.sha256 ? { sha256: current.sha256 } : {}),
          ...(current.changed !== undefined ? { changed: current.changed } : {}),
          ...(current.errors?.length ? { errors: current.errors } : {}) }
      }))
      return attachState({ works }, this.stateExists, summary)
    }
    if (kind === 'preferences') {
      const readRow = async (row, type) => row.content
        ? { id: row.id, status: row.status, ...await this.file(join(row.content.notesRoot, row.content.relativePath)) }
        : { ...row, registered: false, kind: type }
      const rules = await Promise.all((this.state.skills ?? []).filter(row => !row.sample).map(row => readRow(row, 'rule')))
      const discovered = await discoverRuleFiles(this.notes, rules.map(row => ({ ...row, ...row.value,
        content: this.state.skills.find(saved => saved.id === row.id)?.content })), this.state.deletedRuleIds)
      for (const row of discovered.rules) rules.push({ id: row.id, status: 'proposed',
        ...await this.file(join(row.content.notesRoot, row.content.relativePath)) })
      return attachState({ activeStyleId: this.state.activeStyleId ?? null,
        voice: this.state.voice ? await readRow(this.state.voice, 'voice') : null,
        styles: await Promise.all((this.state.styles ?? []).filter(row => !row.sample).map(row => readRow(row, 'style'))),
        rules, ruleFileIssues: discovered.issues }, this.stateExists, summary)
    }
    if (kind === 'materials') return attachState({ materials: await Promise.all(this.files.filter(row => ['material', 'source'].includes(row.kind))
      .map(row => this.file(join(row.reference.notesRoot, row.reference.relativePath)))) }, this.stateExists, summary)
    if (kind === 'metrics') return attachState({ metrics: this.state.metrics ?? [], accounts: this.state.accounts ?? [] }, this.stateExists, summary)
    if (kind === 'people') return attachState({ people: this.state.people ?? [], angles: this.state.angles ?? [] }, this.stateExists, summary)
    throw new Error('Unknown read kind')
  }
}
