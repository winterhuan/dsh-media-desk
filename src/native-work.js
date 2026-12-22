/** Host-owned native stage binding and candidate acceptance for registered creative objects. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { applyOps } from './ops.js'
import { normalizeStyle } from './style.js'
import { applyRevision } from './produce.js'
import { tr } from './i18n.js'
import { DeskReader } from './desk-reader.js'
import { validateRuleProposal } from './rule-files.js'
import { findWikiWritingSkill, readWikiWritingSkills } from './wiki.js'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const failure = (code, message, status = 409) => Object.assign(new Error(message), { code, status })
const active = row => ['pending', 'running', 'waiting', 'candidate', 'save-failed'].includes(row.status)
const stageText = row => row.kind === 'production'
  ? `Media Desk production ${row.id}. ${row.instructions}\nRead media_desk_read for the bound file and frozen preferences. Save the final title, sources and manuscript directly in that file. Call media_desk_complete with requestId ${row.id}, the saved expectedContent, plan and sources/ruleChecks. Completion accepts the file immediately; subsequent chat failure does not undo it. Do not generate the planned images yourself.`
  : `Media Desk stage ${row.id} (${row.kind}).\n${row.instructions}\nRead media_desk_read for the stage and current Notes version. Submit the structured candidate using media_desk_submit_result, then finish this turn. Do not poll acceptance within this turn: the Host accepts a candidate only after the native turn succeeds. `
  + (row.kind === 'rules' ? 'Write proposal files directly under stage.ruleDirectory, validate them and submit ruleFiles[{id,sha256}] plus pendingReview[]. Do not edit the source work or activate rules.'
    : 'For this structured stage, submit a candidate without editing its current Notes file.')
function stripJsonDataLines(text) {
  return text.split('\n').filter(line => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return true
    try {
      const parsed = JSON.parse(trimmed)
      return !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    } catch {
      return true
    }
  }).join('\n')
}
const readonly = messages => messages.some(message => message.source?.kind === 'user'
  && /(?:\bread[ -]only\b|只读|禁止写入|(?:^|[，。,.!！；;：:\s])(?:但|请|先|暂且|暂时)?(?:不要|别|勿)(?:(?:保存|写入|修改|改动)(?:(?:这个|这篇|这份|当前|原有|原|任何)?(?:文件|原稿|原文|本文|文章|作品|草稿|内容|东西))?|(?:做|进行)?任何(?:保存|写入|修改|改动))(?=$|[，。,.!！；;\s]))/i.test(stripJsonDataLines(message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))))

/** One Host service for native stages, ordinary edits and structured stages. */
export class NativeWork {
  constructor(ctx, store, sessions) {
    this.ctx = ctx
    this.store = store
    this.sessions = sessions
    this.agents = new Map()
    this.claims = new Map()
    this.barriers = new Map()
    this.recoveryPending = new Set()
  }

  /** Startup records uncertain work without repeating model, image or Wiki effects. */
  async init() {
    const state = await this.store.read()
    if (state.items.some(row => row.captureStatus === 'pending')) await this.store.mutate('保留中断的摄取', draft => {
      for (const work of draft.items) if (work.captureStatus === 'pending') {
        work.captureStatus = 'failed'; work.captureError = 'Ingestion was interrupted; inspect the retained conversation before retrying.'
      }
    })
    const interrupted = new Set()
    for (const row of state.nativeRequests ?? []) if (active(row) && row.turn !== undefined) {
      this.recoveryPending.add(row.sessionId)
      const events = await this.events(row.sessionId, row.startSeq)
      const end = events.find(event => event.type === 'turn/end' && event.data.turn === row.turn)
      if (row.status !== 'save-failed' && (end?.data.reason.kind !== 'completed' || !row.candidateSaved && !row.candidate)) interrupted.add(row.id)
    }
    if (!state.nativeRequests?.some(row => active(row))) return
    await this.store.mutate('记录中断的原生受理', draft => {
      for (const row of draft.nativeRequests ?? []) if (active(row)) {
        if (interrupted.has(row.id) || row.status === 'pending' && row.turn === undefined) {
          row.status = 'interrupted'; row.error = 'Native admission was interrupted; inspect the retained Session before retrying'
        } else if (row.status === 'waiting') row.status = row.candidateSaved ? 'candidate' : 'running'
      }
    }, { undoable: false })
  }

  service(name) { return this.sessions.service(name) }

  /** Read canonical native history using the public, paged Session query. */
  async events(sessionId, fromSeq = 0) {
    const records = []
    let beforeSeq, throughSeq
    for (;;) {
      const page = await this.service('sessionController').events({ address: { kind: 'session', sessionId }, maxMessages: 1000,
        ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(throughSeq === undefined ? {} : { throughSeq }) }, this.store.owner.signal)
      throughSeq ??= page.cursor
      const events = page.records.filter(record => record.type === 'event').map(record => record.event)
      records.unshift(...events.filter(event => event.seq >= fromSeq))
      const first = events[0]?.seq
      if (!page.hasMore || first === undefined || first <= fromSeq) return records
      if (beforeSeq !== undefined && first >= beforeSeq) throw failure('native/history-invalid', 'Native history did not advance')
      beforeSeq = first
    }
  }

  /** Register native listeners before a creative Agent can consume input after cold recovery. */
  attach(ctx) {
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      this.claims.set(agent.id, { requestId: message.source?.rpcId, turn })
    })

    ctx.on('agent/pre-step', async (payload, next) => {
      // Prompt dispatch can inherit a Store write; stage binding must queue independently.
      try { await this.store.owner.track(() => this.prepare(payload)) } catch (error) {
        this.ctx.logger.error(error)
      }
      return next()
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/end' && this.claims.get(session.id)?.turn === event.data.turn) this.claims.delete(session.id)
      if (event.type !== 'turn/end' && event.type !== 'agent/inbox/spliced') return
      const previous = this.barriers.get(session.id) ?? Promise.resolve()
      const operation = previous.then(() => this.store.owner.track(() => this.observe(session, event)))
      this.barriers.set(session.id, operation.catch(error => { this.ctx.logger.error(error) }))
    })
    ctx.on('agent/created', async ({ agent }) => {
      this.agents.set(agent.id, agent)
      await this.recover(agent)
    })
    ctx.on('agent/disposed', ({ agent }) => { this.agents.delete(agent.id) })
  }

  async prepare({ agent, messages, turn, step, modelSelection }) {
    await this.barriers.get(agent.id)
    const association = this.sessions.requireAssociation(agent)
    this.agents.set(agent.id, agent)
    const state = await this.store.read()
    if (!state.nativeRequests?.some(row => row.associationId === association.id && active(row))) return
    const history = await this.events(agent.id)
    const startSeq = history.findLast(event => event.type === 'turn/start' && event.data.turn === turn)?.seq
    if (startSeq === undefined) throw failure('native/turn-missing', 'Native turn start is unavailable')
    const incoming = messages.filter(message => message.source?.kind === 'user')
    const interrupted = []
    await this.store.mutate('原生输入', draft => {
      for (const message of incoming) {
        const request = draft.nativeRequests?.find(row => row.associationId === association.id && row.requestId === message.source.rpcId && active(row))
        const insertion = history.find(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(row => row.id === message.id))
        const input = { target: insertion?.data.target, fingerprint: hash(message) }
        for (const row of draft.nativeRequests ?? []) if (row.associationId === association.id && active(row)) {
          if (row !== request || row.inputFingerprint && row.inputFingerprint !== input.fingerprint
            || row.inputTarget && row.inputTarget !== input.target
            || row === request && (request.inputTextHash !== hash(message.content) || insertion && hash(insertion.data.inserted.find(row => row.id === message.id)) !== input.fingerprint)) {
            row.status = 'interrupted'
            row.error = 'New or changed native input superseded this stage'
            interrupted.push(structuredClone(row))
          }
        }
        if (request && active(request)) {
          request.status = 'running'
          request.turn = turn
          request.startSeq = startSeq
          request.messageId = message.id
          request.inputFingerprint = input.fingerprint
          request.inputTarget = input.target
        }
      }
      for (const request of draft.nativeRequests ?? []) if (request.sessionId === agent.id && request.turn === turn && active(request)) {
        request.actualModels ??= []
        if (!request.actualModels.some(row => row.step === step)) request.actualModels.push({ step, ...modelSelection })
      }
    }, { undoable: false })
    for (const row of interrupted) await this.ctx.mediaDesk.producer?.nativeEnded(row)
  }

  async pendingInput(state, workId) {
    const stage = state.nativeRequests?.findLast(row => row.workId === workId && row.turn !== undefined && active(row) && row.status !== 'save-failed')
    if (!stage || !this.sessions.associations.some(row => row.id === stage.associationId && row.sessionId === stage.sessionId && row.active !== false && row.status === 'bound')) return []
    const native = await this.service('sessionController').state({ sessionId: stage.sessionId }, this.store.owner.signal)
    return native.running ? native.pendingInput : []
  }

  async observe(session, event) {
    if (event.type === 'agent/inbox/spliced' && event.data.outcome === 'canceled') {
      const inbox = { 'next-turn': [], 'next-step': [] }
      for (const row of await this.events(session.id)) {
        if (row.seq >= event.seq) break
        if (row.type === 'agent/inbox/spliced') inbox[row.data.target].splice(row.data.start, row.data.removedCount, ...row.data.inserted)
      }
      const removed = new Set(inbox[event.data.target].slice(event.data.start, event.data.start + event.data.removedCount).map(message => message.source?.rpcId))
      const interrupted = []
      await this.store.mutate('原生队列变化', draft => {
        for (const row of draft.nativeRequests ?? []) if (row.sessionId === session.id && row.status === 'pending' && removed.has(row.requestId)) {
          row.status = 'interrupted'
          row.error = 'Pending native input was removed or replaced'
          interrupted.push(structuredClone(row))
        }
      }, { undoable: false })
      for (const row of interrupted) await this.ctx.mediaDesk.producer?.nativeEnded(row)
    }
    if (event.type === 'turn/end') {
      const state = await this.store.read()
      const captures = state.items.filter(row => row.captureStatus === 'pending' && row.captureRequest?.sessionId === session.id)
      if (captures.length) {
        const events = await this.events(session.id)
        const start = events.findLast(row => row.type === 'turn/start' && row.data.turn === event.data.turn)
        const requests = new Set(events.filter(row => row.type === 'user/message' && row.seq > start?.seq && row.seq < event.seq).map(row => row.data.source?.rpcId))
        // The agent may save sources but end the turn without reporting; accept them when every reference reads back.
        const saved = new Set()
        for (const work of captures) if (requests.has(work.captureRequest.requestId) && await this.savedSources(work)) saved.add(work.id)
        await this.store.mutate('摄取任务结束', draft => {
          for (const work of draft.items) if (work.captureStatus === 'pending' && work.captureRequest?.sessionId === session.id && requests.has(work.captureRequest.requestId)) {
            if (saved.has(work.id)) { work.captureStatus = 'complete'; delete work.captureError; continue }
            work.captureStatus = 'failed'
            work.captureError = 'Source ingestion did not confirm saved sources. Inspect the retained draft and retry.'
          }
        })
      }
      await this.finish(session.id, event.data.turn)
    }
  }

  /** True when the work lists Wiki source files and each one reads back non-empty. */
  async savedSources(work) {
    const sources = work.noteMetadata?.sources?.filter(row => row.reference) ?? []
    if (!sources.length) return false
    for (const source of sources) {
      const file = await this.store.sourceFile(work, source.reference).catch(() => null)
      if (!file?.text.trim()) return false
    }
    return true
  }

  async recover(agent) {
    const state = await this.store.read()
    for (const request of state.nativeRequests ?? []) if (request.sessionId === agent.id && active(request) && request.turn !== undefined) {
      await this.finish(agent.id, request.turn, { schedule: !this.recoveryPending.has(agent.id) })
      if (this.recoveryPending.has(agent.id)) await this.store.mutate('核对中断的原生轮次', draft => {
        const row = draft.nativeRequests.find(row => row.id === request.id)
        if (active(row) && row.status !== 'save-failed') { row.status = 'interrupted'; row.error = 'The original native turn has no durable successful result' }
      }, { undoable: false })
    }
    this.recoveryPending.delete(agent.id)
  }

  async actor(exec, write = false, checkSelection = write) {
    exec.signal.throwIfAborted()
    const association = this.sessions.requireAssociation(exec.agent)
    const state = await this.store.read()
    const events = await this.events(exec.agent.id)
    const call = events.findLast(row => row.type === 'tool/call' && row.data.callId === (exec.rootCallId ?? exec.callId))
    const start = call && events.findLast(row => row.type === 'turn/start' && row.data.turn === call.data.turn && row.seq < call.seq)
    const message = start && events.findLast(row => row.type === 'user/message' && row.seq > start.seq && row.seq < call.seq && row.data.source?.kind === 'user')?.data
    if (!message) throw failure('native/input-missing', 'No current native user input authorizes this operation')
    const current = { turn: call.data.turn, messageId: message.id, fingerprint: hash(message),
      readOnly: readonly([message]), selectionVersions: {} }
    for (const block of message.content) if (block.type === 'text') {
      for (const match of block.text.matchAll(/\[Media Desk selection: (\{[^\n]+\})\]/g)) {
        try {
          const parsed = JSON.parse(match[1])
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) Object.assign(current.selectionVersions, parsed)
        } catch {
          // Ignore malformed selection markers in free-form user text.
        }
      }
    }
    if (write && current.readOnly) throw failure('native/read-only', 'This input permits reading only', 403)
    if (checkSelection) this.store.notes.assertExpected(state, current.selectionVersions ?? {})
    return { association, state, current }
  }

  /** Return bounded current content, references and the owned stage; omit settings and credentials. */
  async read(exec, { kind = 'work', id, offset = 0, limit = 12000 }) {
    const { association, state } = await this.actor(exec)
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20000) throw failure('native/read-range', 'Invalid read range', 400)
    const page = value => {
      const text = JSON.stringify(value)
      return text.length <= limit && offset === 0 ? value : { text: text.slice(offset, offset + limit), truncated: text.length > offset + limit, nextOffset: text.length > offset + limit ? offset + limit : null }
    }
    if (kind === 'work') {
      const workId = id || association.workId
      if (association.workId !== null && workId !== association.workId) throw failure('native/foreign-object', `This Session owns work ${association.workId}. For the current work call media_desk_read with {"kind":"work"} and omit id; stage and association ids are not work ids.`, 403)
      const work = state.items.find(row => row.id === workId)
      if (!work) {
        if (workId !== null) throw failure('native/work-missing', 'Work not found. For a global review, call media_desk_read with kind work and omit id or pass null or an empty string to list works, then use a returned work id. Stage and association ids do not identify works.', 404)
        return page({ works: state.items.map(row => ({ id: row.id, title: row.title, status: row.status, content: row.content })),
          stage: this.currentStage(state, association) })
      }
      const stage = this.currentStage(state, association)
      const production = work.production && { ...work.production, article: undefined, aiArticle: undefined }
      const drafts = Object.fromEntries(Object.entries(work.drafts ?? {}).map(([key, row]) => [key, { aiVersion: row.aiVersion, version: row.textVersion }]))
      return page({ id: work.id, title: work.title, kind: work.kind, status: work.status, content: work.content, production, drafts, url: work.url, source: work.source, tags: work.tags,
        sourceContent: work.sourceContent, materialContent: work.materialContent, sources: work.noteMetadata?.sources,
        captureStatus: work.captureStatus, captureError: work.captureError, reviewPath: work.reviewPath,
        people: state.people.filter(row => work.personaIds?.includes(row.id)), angles: state.angles.filter(row => work.angleId === row.id),
        body: work.body, styleId: work.styleId, previousVersion: work.previousVersion, stage })
    }
    if (kind === 'preferences') {
      const work = state.items.find(row => row.id === association.workId)
      const stage = this.currentStage(state, association)
      if (association.workId === null) return page({ voice: state.voice, activeStyleId: state.activeStyleId,
        styles: state.styles.filter(row => !row.sample).map(({ samples, sampleContent, sampleMaterial, ...style }) => style),
        rules: state.skills.filter(row => !row.sample), ruleFileIssues: state.ruleFileIssues, stage: this.currentStage(state, association) })
      if (stage?.preferenceVersions) {
        const refs = stage.preferenceVersions
        const load = async reference => {
          if (!reference) return null
          if (reference.presetId) return state.styles.find(row => row.id === reference.presetId)
          if (reference.wikiSkillId) return { id: reference.wikiSkillId, kind: 'wiki-skill', skillName: reference.skillName, skillPath: reference.skillPath, checkerScript: reference.checkerScript ?? null, checklistPath: reference.checklistPath ?? null }
          const bytes = await this.store.notes.readBytes(reference)
          if (createHash('sha256').update(bytes).digest('hex') !== reference.sha256) throw failure('native/preference-conflict', 'Frozen writing preference changed')
          return { id: reference.id, ...this.store.notes.parseManaged(bytes, reference, reference.id, reference.kind).value }
        }
        return page({ voice: await load(refs.voice), style: await load(refs.style), rules: await Promise.all(refs.rules.map(load)), stage: this.currentStage(state, association) })
      }
      const effectiveStyleId = work.styleId === undefined ? state.activeStyleId : work.styleId
      const wikiSkill = typeof effectiveStyleId === 'string' && effectiveStyleId.startsWith('skill:')
        ? findWikiWritingSkill(await readWikiWritingSkills(work.content?.wikiRoot ?? this.store.notes.wikiRoot), effectiveStyleId)
        : null
      return page({ voice: state.voice, activeStyleId: state.activeStyleId,
      ...(wikiSkill ? { writingSkill: wikiSkill } : {}),
      styles: wikiSkill ? [] : state.styles.filter(row => row.id === effectiveStyleId), rules: state.skills.filter(row => !row.sample && ['active', 'exported'].includes(row.status)),
      stage: this.currentStage(state, association) })
    }
    if (kind === 'materials') return page({ materials: state.items.filter(row => row.materialContent).map(row => ({ id: row.id, title: row.sourceMaterial?.title ?? row.title, source: row.sourceMaterial?.source ?? row.source, materialContent: row.materialContent })), stage: this.currentStage(state, association) })
    if (kind === 'metrics' && association.workId === null) return page({ metrics: state.metrics.map(row => ({ ...row, itemId: row.itemId || null })), accounts: state.accounts })
    throw failure('native/read-kind', 'Unsupported reading scope', 400)
  }

  currentStage(state, association) {
    const stage = state.nativeRequests?.findLast(row => row.associationId === association.id && (active(row) || row.kind === 'production' && row.status === 'interrupted' && state.items.find(work => work.id === row.workId)?.production?.attemptId === row.id))
    if (!stage) return null
    return { id: stage.id, kind: stage.kind, workId: stage.workId, status: stage.status,
      expectedContent: stage.expectedContent, instructions: stage.instructions,
      settings: stage.data.settings, format: stage.data.format, withImages: stage.data.withImages, preferenceVersions: stage.data.preferenceVersions,
      selectedMaterial: stage.data.sampleMaterial, planId: stage.data.planId, language: stage.data.language, materialVersion: stage.data.materialVersion,
      learningSource: stage.data.learningSource, editFeedback: stage.data.editFeedback,
      ...(stage.kind === 'rules' ? { ruleDirectory: join(this.store.notes.root, 'preferences/rules') } : {}) }
  }

  /** Validate registered file bytes without invoking Store hydration or publishing a save. */
  async validate(exec, { file_path }) {
    exec.signal.throwIfAborted()
    const association = this.sessions.requireAssociation(exec.agent)
    if (typeof file_path !== 'string' || !isAbsolute(file_path)) throw failure('native/file-path', 'Provide an absolute registered Notes path', 400)
    // Store reads adopt external edits and write history; validation must remain read-only.
    const state = JSON.parse(await readFile(this.store.file, 'utf8'))
    const files = []
    const add = (reference, id, kind) => { if (reference) files.push({ reference, id, kind }) }
    for (const item of state.items) if (association.workId === null || association.workId === item.id) {
      add(item.content, item.id, 'work')
      add(item.materialContent, item.id, 'material')
    }
    if (association.workId === null) {
      for (const row of state.styles) if (!row.preset && !row.sample) {
        add(row.content, row.id, 'style')
        add(row.sampleContent, row.id + '-samples', 'material')
      }
      for (const row of state.skills) if (!row.sample) add(row.content, row.id, 'rule')
      add(state.voice?.content, 'personal-voice', 'voice')
    }
    const file = files.find(({ reference }) => join(reference.notesRoot, reference.relativePath) === resolve(file_path))
    const newRulePath = [...this.store.notes.roots].some(root => /^preferences\/rules\/[^/]+\.md$/.test(relative(root, resolve(file_path)).replaceAll('\\', '/')))
    if (!file && association.workId === null && newRulePath) {
      const reader = await new DeskReader({ dataRoot: dirname(this.store.file), wikiRoot: this.store.notes.wikiRoot }).load()
      const result = await reader.file(file_path)
      exec.signal.throwIfAborted()
      return { file_path: resolve(file_path), id: result.id, kind: 'rule', registered: false,
        valid: result.valid, sha256: result.sha256, errors: result.errors }
    }
    if (!file) throw failure('native/file-unregistered', 'This Session has no editable registered file at this path. Read media_desk_read for its current content reference.', 403)
    const result = await this.store.notes.validate(file.reference, file.id, file.kind)
    exec.signal.throwIfAborted()
    return { file_path: resolve(file_path), id: file.id, kind: file.kind, ...result }
  }

  /** Apply current, owned edits; changed media prompts invalidate old renders and return targets for explicit redraw. */
  async edit(exec, { operations, expectedContent = {}, expectedPreferences = {}, resultId }) {
    return this.store.run(async () => {
      const { association, state: observed, current } = await this.actor(exec, true, false)
      if (!Array.isArray(operations) || !operations.length || operations.length > 24 || JSON.stringify(operations).length > 200000) throw failure('native/operations-invalid', 'Provide 1–24 bounded operations', 400)
      const workOps = new Set(['update_item', 'delete_item', 'schedule_item', 'set_status', 'save_draft', 'update_production', 'revise_production'])
      const globalOps = new Set(['add_item', 'add_skill', 'update_skill', 'delete_skill', 'add_style', 'update_style', 'delete_style', 'set_style', 'add_metric', 'update_metric', 'delete_metric', 'add_person', 'update_person', 'delete_person', 'add_angle', 'update_angle', 'delete_angle'])
      const identity = resultId ?? exec.callId
      if (typeof identity !== 'string' || !identity || identity.length > 100) throw failure('native/result-id', 'Invalid result identity', 400)
      const resultKey = `native:${association.id}:${identity}`
      const revisions = operations.filter(row => row.op === 'revise_production')
      const preferences = operations.flatMap(operation => {
        const kind = /^(update|delete)_(style|skill)$/.exec(operation.op)?.[2]
        const row = kind && (kind === 'style' ? observed.styles : observed.skills).find(row => row.id === operation.id)
        return row?.content ? [{ kind: kind === 'style' ? 'style' : 'rule', id: row.id, version: expectedPreferences[(kind === 'style' ? 'style:' : 'rule:') + row.id], reference: row.content }] : []
      })
      const result = await this.store.mutate('原生编辑', draft => {
        const state = draft
        this.store.notes.assertExpected(state, current.selectionVersions ?? {})
        const structured = state.nativeRequests?.find(row => row.associationId === association.id && active(row) && row.turn === current.turn)
        for (const operation of operations) {
          if (workOps.has(operation.op)) {
            if (association.workId !== null && operation.id !== association.workId) throw failure('native/foreign-object', 'This Session owns another work', 403)
            const item = state.items.find(row => row.id === operation.id)
            if (!item) throw failure('native/work-missing', 'Work not found', 404)
            if (item.content && !expectedContent[item.id]) throw failure('native/version-required', 'Read and provide the current work content version', 400)
            if (structured && structured.kind !== 'production' && structured.workId === item.id) throw failure('native/stage-edit-conflict', 'Submit this structured stage through media_desk_submit_result')
            if (operation.op === 'revise_production') {
              if (!item.production || (item.production.attemptId ?? null) !== (operation.attemptId ?? null)) throw failure('native/production-conflict', 'Read and provide the current production attempt')
              if (!operation.revision || typeof operation.revision !== 'object' || Array.isArray(operation.revision)) throw failure('native/revision-invalid', 'Provide a production revision object', 400)
            }
          } else if (!globalOps.has(operation.op) || association.workId !== null) throw failure('native/operation-denied', 'Operation requires the global assistant', 403)
          if (['add_skill', 'update_skill'].includes(operation.op) && (operation.status !== undefined && operation.status !== 'proposed'
            || operation.op === 'update_skill' && state.skills.find(row => row.id === operation.id)?.status !== 'proposed')) throw failure('native/rule-review-required', 'Writing rules require user review and activation', 403)
          const kind = /^(update|delete)_(style|skill)$/.exec(operation.op)?.[2]
          const preference = kind && (kind === 'style' ? state.styles : state.skills).find(row => row.id === operation.id)
          if (preference?.content) {
            const version = expectedPreferences[(kind === 'style' ? 'style:' : 'rule:') + operation.id]
            if (preference.content.status !== 'ready' || preference.content.sha256 !== version?.sha256 || preference.content.revision !== version?.revision) throw failure('native/preference-conflict', 'Read and provide the current writing preference version')
            const pinned = preferences.find(row => row.id === operation.id && row.kind === (kind === 'style' ? 'style' : 'rule'))
            pinned.reference = structuredClone(preference.content)
          }
        }
        let result
        if (!revisions.length) result = applyOps(draft, operations)
        else {
          result = { receipts: [], errors: [] }
          for (const operation of operations) {
            if (operation.op !== 'revise_production') {
              const applied = applyOps(draft, [operation])
              result.receipts.push(...applied.receipts); result.errors.push(...applied.errors)
              continue
            }
            const item = draft.items.find(row => row.id === operation.id)
            const production = item.production
            const revision = operation.revision
            const article = typeof revision.article === 'string' && revision.article.trim()
            const text = article || Array.isArray(revision.edits)
            const updated = { ...production, ...(text && item.content ? { article: item.body } : {}) }
            const previousText = updated.article
            const previousPrompts = [production.cover, ...production.images ?? [], ...production.shots ?? []].filter(Boolean).map(asset => [asset, asset.prompt])
            const applied = applyRevision(updated, revision, { canDraw: false })
            if (applied.errors.length) throw failure('native/revision-invalid', applied.errors.join('; '), 400)
            if (!applied.receipts.length) throw failure('native/revision-invalid', 'No supported production changes were provided', 400)
            for (const [asset, prompt] of previousPrompts) {
              if (asset.prompt === prompt) continue
              asset.renderId = randomUUID()
              if (asset.media) asset.status = 'done'
              else if (['running', 'pending'].includes(asset.status)) asset.status = 'idle'
              asset.error = null
              delete asset.pendingId
            }
            const selectsText = article || updated.article !== previousText
            if (!selectsText) updated.article = production.article
            if (updated.title !== production.title) item.title = updated.title
            Object.assign(production, updated)
            if (selectsText) {
              production.current = true
              for (const row of Object.values(item.drafts ?? {})) row.current = false
            }
            result.receipts.push({ text: tr('修改《{title}》', { title: production.title }), target: item.id, kind: 'item', redrawTargets: applied.targets })
          }
        }
        if (result.errors.length) throw failure('native/operation-invalid', result.errors.join('; '), 400)
        return result
      }, { expectedContent, resultKey, payloadHash: hash({ operations, expectedContent, expectedPreferences }),
        validateAcceptance: () => {
          exec.signal.throwIfAborted()
          this.sessions.requireAssociation(exec.agent)
          for (const operation of revisions) if ((this.store.state.items.find(row => row.id === operation.id)?.production?.attemptId ?? null) !== (operation.attemptId ?? null)) {
            throw failure('native/production-conflict', 'Production attempt changed before acceptance')
          }
          this.store.notes.assertExpected(observed, current.selectionVersions ?? {})
          const record = this.store.writes.records.find(row => row.resultKey === resultKey)
          for (const { kind, id, version, reference } of preferences) {
            const current = (kind === 'style' ? this.store.state.styles : this.store.state.skills).find(row => row.id === id)?.content
            const displaced = record?.files.find(row => row.kind === kind && row.subjectId === id)?.displaced
            if (current?.revision !== version?.revision || current.sha256 !== version?.sha256
              || createHash('sha256').update(this.store.notes.readBytesSync(displaced ?? reference)).digest('hex') !== version.sha256) {
              throw failure('native/preference-conflict', 'Writing preference changed before acceptance')
            }
          }
        } })
      delete result.state
      return result
    })
  }

  /** Durably claim a stage before Session resolution or model preparation; duplicate production reuses its attempt. */
  async request(kind, workId, instructions, { producer, data = {} } = {}) {
    const assertPlan = state => {
      if (kind !== 'article') return
      const production = state.items.find(row => row.id === workId)?.production
      const plan = state.nativeRequests?.find(row => row.id === data.planId && row.kind === 'plan' && row.workId === workId)
      if (production?.attemptId !== data.planId || production.status !== 'running' || plan?.status !== 'accepted'
        || !state.receipts?.some(row => row.resultKey === 'stage:' + data.planId)) {
        throw failure('native/plan-stale', 'The script belongs to another production plan')
      }
    }
    const claimed = await this.store.run(async () => {
      let state = await this.store.read()
      let work = workId === null ? null : state.items.find(row => row.id === workId)
      if (producer && work?.imported && !work.content) {
        const draft = structuredClone(state)
        const associations = (await this.sessions.list()).filter(row => row.status === 'bound' && row.active !== false)
        const plan = this.store.notes.migrationPlan(draft, associations, draft, [workId])
        await this.store.notes.preflightMigration(plan)
        const files = await this.store.notes.prepareMigration(draft, plan)
        files.push(...await this.store.notes.prepareManaged(state, draft))
        await this.store.commitFiles(state, draft, files, { label: tr('登记作品文件'), result: { workId } })
        state = await this.store.read()
        work = state.items.find(row => row.id === workId)
      }
      assertPlan(state)
      const attemptId = work?.production?.attemptId
      const existing = producer && state.nativeRequests?.find(row => row.workId === workId && row.producer
        && (active(row) || row.status === 'accepted' && row.id === attemptId && (state.nativeRequests.some(stage => stage.data.planId === attemptId && active(stage))
          || work.production.status === 'running' || [work.production.cover, ...work.production.images ?? [], ...work.production.shots ?? []].some(asset => asset && ['pending', 'running'].includes(asset.status)))))
      if (existing) return { request: existing, reused: true }
      if (workId !== null && !work) throw failure('native/work-missing', 'Work not found', 404)
      if (work?.content?.status && work.content.status !== 'ready') throw failure(work.content.code, work.content.error)
      const request = { id: randomUUID(), requestId: randomUUID(), kind, workId, producer: Boolean(producer), status: 'pending',
        expectedContent: work?.content ? { [workId]: structuredClone(work.content) } : {},
        createdAt: new Date().toISOString(), instructions, data }
      if (kind === 'rules' && data.sourceWorkId) {
        const source = state.items.find(row => row.id === data.sourceWorkId)
        if (!source?.content) throw failure('native/work-missing', tr('作品尚未登记 Notes 文件'), 404)
        this.store.notes.assertExpected(state, { [source.id]: data.expectedSourceContent })
        request.expectedContent = { [source.id]: structuredClone(source.content) }
        request.data.learningSource = { id: source.id, title: source.title, current: source.content.snapshot,
          originals: [source.production?.aiVersion, ...Object.values(source.drafts ?? {}).map(row => row.aiVersion)].filter(Boolean) }
      }
      if (kind === 'production') { request.requestId = request.id; request.data.content = structuredClone(work.content) }
      if (producer) {
        const settings = await this.ctx.mediaDesk.settings.read()
        if (kind !== 'production') await writeFileAtomic(join(this.store.root, 'native-settings', request.id + '.json'), JSON.stringify(settings), { mode: 0o600, dirMode: 0o700 })
        request.data.language = work?.content?.language ?? work?.lang ?? 'zh'
        request.data.materialVersion = work?.content?.snapshot ?? null
        request.data.settings = { imageCount: settings.imageCount, shotCount: settings.shotCount, imageReady: this.ctx.mediaDesk.producer.ready(settings) }
        request.data.format = data.format ?? work.production?.format ?? state.draftFormat ?? 'script'
        request.data.withImages = data.withImages ?? work.production?.withImages ?? settings.generateImages !== false
        request.instructions += request.data.format === 'article'
          ? ' Plan an article written in natural paragraphs.' : ' Plan a spoken script with one sentence per line.'
        const selectedStyleId = work.styleId === undefined ? state.activeStyleId : work.styleId
        const selectedStyle = state.styles?.find(row => row.id === selectedStyleId)
        const selectedWikiSkill = typeof selectedStyleId === 'string' && selectedStyleId.startsWith('skill:')
          ? findWikiWritingSkill(await readWikiWritingSkills(work.content?.wikiRoot ?? this.store.notes.wikiRoot), selectedStyleId)
          : null
        request.data.preferenceVersions = { voice: state.voice?.content?.snapshot ?? state.voice?.content,
          style: selectedWikiSkill
            ? { wikiSkillId: selectedWikiSkill.id, skillName: selectedWikiSkill.skillName, skillPath: selectedWikiSkill.skillPath, checkerScript: selectedWikiSkill.checkerScript, checklistPath: selectedWikiSkill.checklistPath }
            : (selectedStyle?.content?.snapshot ?? selectedStyle?.content ?? (selectedStyle?.preset ? { presetId: selectedStyle.id } : null)),
          rules: state.skills
            .filter(row => !row.sample && ['active', 'exported'].includes(row.status) && row.content)
            .map(row => ({ ...(row.content.snapshot ?? row.content), id: row.id, kind: 'rule' })) }
      }
      request.inputTextHash = hash([{ type: 'text', text: stageText(request) }])
      await this.store.mutate('受理原生任务', async draft => {
        (draft.nativeRequests ??= []).push(request)
        if (producer) {
          const target = draft.items.find(row => row.id === workId)
          if (target.production && kind === 'production') target.previousVersion = await this.store.notes.saveSnapshot(target.content, target.id, await this.store.notes.readBytes(target.content))
          target.production = { ...(target.production ?? {}), status: 'running', stage: 'brief', attemptId: request.id,
            format: request.data.format, withImages: request.data.withImages, preferenceVersions: request.data.preferenceVersions }
          if (kind === 'production') for (const key of ['completionKey', 'fileRequestId', 'acceptedSha256']) delete target.production[key]
        }
      }, { undoable: false })
      return { request, reused: false }
    })
    if (claimed.reused) return { ...claimed.request, reused: true }
    try {
      const association = await this.sessions.open(workId)
      const resolved = await this.service('sessionController').resolveAgent(association.sessionId)
      if (resolved.error) throw resolved.error
      const model = resolved.agent.model.current()
      const llm = this.service('llm')
      if (!model || !llm.listProviders().some(row => row.id === model.provider)
        || !(await llm.listModels(model.provider)).some(row => row.id === model.model)) {
        throw failure('session/model-unavailable', tr('当前模型不可用，请在原生会话中选择可用模型后重试'), 503)
      }
      await this.store.run(async () => {
        await this.store.mutate('关联原生任务', draft => {
          const row = draft.nativeRequests.find(row => row.id === claimed.request.id)
          if (!active(row)) throw failure('native/stage-stale', 'The admitted stage was canceled before dispatch')
          assertPlan(draft)
          Object.assign(row, { associationId: association.id, sessionId: association.sessionId, requestedModel: { ...resolved.agent.model.current() } })
        }, { undoable: false })
        await this.service('sessionController').prompt({ sessionId: association.sessionId, requestId: claimed.request.requestId, mode: 'queue',
          content: [{ type: 'text', text: stageText(claimed.request) }] }, this.store.owner.signal)
      })
      return { ...claimed.request, associationId: association.id, sessionId: association.sessionId }
    } catch (error) {
      await this.store.mutate('原生任务受理失败', draft => {
        const row = draft.nativeRequests.find(row => row.id === claimed.request.id)
        if (active(row)) {
          row.status = 'failed'
          row.error = error.message
          const production = draft.items.find(work => work.id === row.workId)?.production
          if (row.producer && production?.attemptId === row.id && production.status === 'running') {
            Object.assign(production, { status: 'failed', stage: 'done', error: error.message, finishedAt: new Date().toISOString() })
          }
        }
      }, { undoable: false })
      throw error
    }
  }

  /** Complete this conversation's saved production without waiting for turn success. */
  async completeFile(exec, args) {
    const { association, state } = await this.actor(exec, true, false)
    const request = state.nativeRequests?.find(row => row.id === args.requestId && row.kind === 'production')
    if (!request || request.associationId !== association.id || association.workId !== null && association.workId !== request.workId) throw failure('native/foreign-stage', 'Production belongs to another conversation', 403)
    return this.ctx.mediaDesk.skillDesk.commitFile({ ...args, source: 'file' }, () => {
      exec.signal.throwIfAborted()
      if (this.sessions.requireAssociation(exec.agent).id !== association.id) throw failure('native/foreign-stage', 'Conversation changed', 403)
    })
  }

  /** Persist a candidate for this actual input/turn; identical duplicates retain their candidate identity. */
  async submit(exec, { stageId, result }) {
    return this.store.run(async () => {
    const { association, state, current } = await this.actor(exec, true)
    const stage = state.nativeRequests?.find(row => row.id === stageId)
    if (!stage || stage.associationId !== association.id || stage.turn !== current.turn || stage.messageId !== current.messageId || stage.inputFingerprint !== current.fingerprint) throw failure('native/foreign-stage', 'Stage is not owned by this native turn', 403)
    const resultHash = hash(result)
    if (stage.candidateHash) {
      if (stage.candidateHash !== resultHash) throw failure('native/result-conflict', 'Stage already has a different candidate')
      const acceptance = state.receipts?.find(row => row.resultKey === 'stage:' + stage.id)
      if (acceptance) return { status: 'accepted', acceptance }
      if (stage.status === 'candidate') return { status: 'candidate', stageId }
    }
    if (!active(stage)) throw failure('native/stage-stale', 'Stage was interrupted or canceled')
    if (!result || typeof result !== 'object' || Array.isArray(result) || JSON.stringify(result).length > 200000) throw failure('native/result-invalid', 'Candidate must be a bounded JSON object', 400)
    this.validateResult(stage, result)
    if (stage.kind === 'rules' && result.ruleFiles) this.validateRuleFiles(state, result.ruleFiles)
    await writeFileAtomic(join(this.store.root, 'native-candidates', stageId + '.json'), JSON.stringify(result), { mode: 0o600, dirMode: 0o700 })
    await this.store.mutate('暂存原生候选', draft => {
      const row = draft.nativeRequests.find(row => row.id === stageId)
      if (!active(row) || row.turn !== current.turn || this.sessions.requireAssociation(exec.agent).id !== association.id || row.candidateHash && row.candidateHash !== resultHash) throw failure('native/stage-stale', 'Stage changed before candidate storage')
      row.candidateSaved = true; row.candidateHash = resultHash; row.status = 'candidate'
    }, { undoable: false, expectedContent: stage.expectedContent })
    return { status: 'candidate', stageId, next: 'Finish this native turn. The Host accepts the candidate after turn completion; do not poll within this turn.' }
    })
  }

  validateResult(stage, result) {
    if (stage.kind === 'article' && (typeof result.article !== 'string' || !result.article.trim() || result.article.length > 200000)) throw failure('native/article-invalid', 'Provide a nonempty Markdown article', 400)
    if (stage.kind === 'style' && (typeof result.name !== 'string' || !result.name.trim() || typeof result.summary !== 'string' || !result.summary.trim())) throw failure('native/style-invalid', 'Provide an observed style name and summary', 400)
    if (stage.kind === 'rules' && result.ruleFiles !== undefined) {
      if (result.rules !== undefined || !Array.isArray(result.ruleFiles) || result.ruleFiles.length > 24
        || new Set(result.ruleFiles.map(row => row?.id)).size !== result.ruleFiles.length
        || result.ruleFiles.some(row => !row || typeof row.id !== 'string' || !row.id || row.id.length > 200
          || !/^[a-f0-9]{64}$/.test(row.sha256) || Object.keys(row).some(key => !['id', 'sha256'].includes(key)))) {
        throw failure('native/rules-invalid', 'Provide up to 24 distinct validated rule file identities and sha256 values', 400)
      }
    } else if (stage.kind === 'rules' && (!Array.isArray(result.rules) || result.rules.length > 24 || result.rules.some(row => !row
      || typeof row.name !== 'string' || !row.name.trim() || typeof row.rule !== 'string' || !row.rule.trim()
      || typeof row.evidence !== 'string' || !row.evidence.trim() || typeof row.scope !== 'string' || !row.scope.trim()
      || ['before', 'after', 'relatedRuleId'].some(key => row[key] !== undefined && typeof row[key] !== 'string')
      || Object.keys(row).some(key => !['name', 'rule', 'evidence', 'scope', 'before', 'after', 'relatedRuleId'].includes(key))))) throw failure('native/rules-invalid', 'Provide up to 24 writing rule proposals with evidence and scope', 400)
    if (stage.kind === 'article') {
      const ids = (stage.data.preferenceVersions?.rules ?? []).map(row => row.id)
      const idSet = new Set(ids)
      const checks = result.ruleChecks ?? []
      if (!Array.isArray(checks)) {
        throw failure('native/rule-checks-required', `Check every frozen writing rule exactly once (missing: [${ids.join(', ')}]); ruleChecks must be an array. Fix violations before submitting.`, 400)
      }
      const seen = new Set()
      const duplicates = []
      const extra = []
      const invalid = []
      for (const row of checks) {
        const id = row && typeof row === 'object' ? row.id : undefined
        if (typeof id !== 'string' || !idSet.has(id)) {
          extra.push(String(id ?? '<missing-id>'))
          continue
        }
        if (seen.has(id)) duplicates.push(id)
        else seen.add(id)
        if (!['pass', 'not-applicable'].includes(row.status)
          || typeof row.reason !== 'string' || !row.reason.trim() || row.reason.length > 2000
          || Object.keys(row).some(key => !['id', 'status', 'reason'].includes(key))) {
          invalid.push(id)
        }
      }
      const missing = ids.filter(id => !seen.has(id))
      if (missing.length || extra.length || duplicates.length || invalid.length) {
        const details = [
          missing.length ? `missing: [${missing.join(', ')}]` : '',
          extra.length ? `unexpected: [${extra.join(', ')}]` : '',
          duplicates.length ? `duplicate: [${[...new Set(duplicates)].join(', ')}]` : '',
          invalid.length ? `invalid: [${[...new Set(invalid)].join(', ')}]` : '',
        ].filter(Boolean).join('; ')
        throw failure('native/rule-checks-required', `Check every frozen writing rule exactly once (${details}); provide id, pass or not-applicable, and a concrete reason. Fix violations before submitting.`, 400)
      }
    }
    if (stage.kind === 'plan') this.ctx.mediaDesk.producer.validatePlan(result, stage.data.settings)
    const allowed = { article: ['article', 'sources', 'ruleChecks'], style: ['name', 'summary', 'tone', 'sentences', 'opening', 'structure', 'logic', 'story', 'flow', 'words', 'avoid', 'samples', 'sources'],
      rules: ['rules', 'ruleFiles', 'pendingReview'], plan: ['title', 'coverText', 'facts', 'outline', 'cover', 'characters', 'images', 'shots', 'sources'] }[stage.kind]
    if (!allowed || Object.keys(result).some(key => !allowed.includes(key))) throw failure('native/result-fields', 'Candidate contains unsupported fields', 400)
    if (result.pendingReview !== undefined && (!Array.isArray(result.pendingReview) || result.pendingReview.length > 24
      || result.pendingReview.some(text => typeof text !== 'string' || !text.trim() || text.length > 2000))) {
      throw failure('native/rules-invalid', 'Pending review suggestions must be a separate bounded list', 400)
    }
    if (result.sources !== undefined && (!Array.isArray(result.sources) || result.sources.length > 24 || result.sources.some(source => !source || typeof source.title !== 'string' || typeof source.reference !== 'string' || source.reference.length > 2000 || typeof source.date !== 'string' || typeof source.limitations !== 'string'))) throw failure('native/sources-invalid', 'Sources require title, reference, date and limitations', 400)
  }

  validateRuleFiles(state, files) {
    for (const file of files) {
      const row = state.skills.find(row => !row.sample && row.id === file.id)
      if (!row?.content || row.content.status !== 'ready' || row.content.sha256 !== file.sha256
        || createHash('sha256').update(this.store.notes.readBytesSync(row.content)).digest('hex') !== file.sha256) {
        throw failure('native/rules-invalid', 'Rule file changed or was not registered; reread preferences and resolve ruleFileIssues')
      }
      validateRuleProposal(row)
      if (row.relatedRuleId && !state.skills.some(other => !other.sample && other.id === row.relatedRuleId)) {
        throw failure('native/rules-invalid', 'The related writing rule no longer exists; reread preferences')
      }
    }
  }

  async finish(sessionId, turn, { schedule = true } = {}) {
    const state = await this.store.read()
    const stages = state.nativeRequests?.filter(row => row.sessionId === sessionId && row.turn === turn && active(row)) ?? []
    if (!stages.length) return
    const resolved = this.agents.has(sessionId) ? { agent: this.agents.get(sessionId) } : await this.service('sessionController').resolveAgent(sessionId)
    if (resolved.error) throw resolved.error
    if (!await this.service('sessions').flush(resolved.agent.session)) throw failure('native/not-durable', 'Native Session could not be flushed')
    const events = await this.events(sessionId, Math.min(...stages.map(row => row.startSeq)))
    const end = events.find(event => event.type === 'turn/end' && event.data.turn === turn)
    if (!end) return
    for (const stage of stages) {
      if (stage.kind === 'production') {
        await this.store.mutate('保留未完成草稿', draft => {
          const row = draft.nativeRequests.find(row => row.id === stage.id)
          if (active(row)) { row.status = 'interrupted'; row.error = 'Draft saved; complete the manuscript before accepting production' }
          const target = draft.items.find(row => row.id === stage.workId)
          if (target?.production?.attemptId === stage.id && !target.production.completionKey) {
            target.production.status = 'interrupted'; target.production.error = row.error
          }
        }, { undoable: false })
        continue
      }
      const input = events.findLast(event => event.type === 'user/message' && event.seq < end.seq && event.data.source?.kind === 'user')
      const matchingInput = input?.data.id === stage.messageId && hash(input.data) === stage.inputFingerprint
      if (end.data.reason.kind !== 'completed' || !matchingInput || !stage.candidateSaved && !stage.candidate) {
        let saveError
        try { this.store.notes.assertExpected(state, stage.expectedContent) } catch (error) { saveError = error.message }
        await this.store.mutate('原生任务结束', draft => {
          const row = draft.nativeRequests.find(row => row.id === stage.id)
          if (!active(row)) return
          row.status = ['aborted', 'interrupted', 'blocked'].includes(end.data.reason.kind) ? 'interrupted' : 'failed'
          row.error = saveError ?? (stage.candidateSaved || stage.candidate ? `Native turn ended: ${end.data.reason.kind}` : 'Native turn did not submit a candidate')
          row.endSeq = end.seq
        }, { undoable: false })
        await this.ctx.mediaDesk.producer?.nativeEnded(stage)
        continue
      }
      const validate = () => {
        const current = this.store.activeDraft?.nativeRequests?.find(row => row.id === stage.id) ?? this.store.state.nativeRequests?.find(row => row.id === stage.id)
        if (!current || !active(current) || current.candidateHash !== stage.candidateHash) throw failure('native/stage-stale', 'Native stage is no longer current')
        const association = this.sessions.requireAssociation(resolved.agent)
        if (association.id !== stage.associationId) throw failure('native/stage-stale', 'The work uses another conversation')
        if (stage.kind === 'article' && (this.store.activeDraft ?? this.store.state).items.find(row => row.id === stage.workId)?.production?.attemptId !== stage.data.planId) {
          throw failure('native/plan-stale', 'The script belongs to another production plan')
        }
        if (stage.kind === 'rules' && stage.ruleFiles) {
          for (const file of stage.ruleFiles) {
            const reference = (this.store.activeDraft ?? this.store.state).skills.find(row => row.id === file.id)?.content
            if (!reference || createHash('sha256').update(this.store.notes.readBytesSync(reference)).digest('hex') !== file.sha256) {
              throw failure('native/rules-invalid', 'Rule file changed before stage completion')
            }
          }
        }
      }
      try {
        const candidate = stage.candidate ?? JSON.parse(await readFile(join(this.store.root, 'native-candidates', stage.id + '.json'), 'utf8'))
        if (hash(candidate) !== stage.candidateHash) throw failure('native/candidate-invalid', 'Retained native candidate changed')
        if (stage.kind === 'rules') stage.ruleFiles = candidate.ruleFiles
        if (stage.status === 'save-failed') await this.store.mutate('重试原生成果保存', draft => {
          validate()
          const row = draft.nativeRequests.find(row => row.id === stage.id)
          row.status = 'candidate'; delete row.pendingId; delete row.error
        }, { undoable: false })
        const result = await this.store.mutate('接受原生成果', draft => {
          validate()
          const row = draft.nativeRequests.find(row => row.id === stage.id)
          this.accept(draft, { ...row, candidate })
          row.status = 'accepted'; row.endSeq = end.seq; delete row.candidate; delete row.pendingId; delete row.error
          return { stageId: stage.id, workId: stage.workId }
        }, { undoable: stage.kind !== 'style', expectedContent: stage.expectedContent, resultKey: `stage:${stage.id}`, payloadHash: stage.candidateHash,
          validateAcceptance: validate })
        if (schedule) await this.ctx.mediaDesk.producer?.nativeAccepted(stage, result.acceptance)
        else if (stage.kind === 'article') await this.ctx.mediaDesk.producer?.complete(stage.workId, { recover: true, attemptId: stage.data.planId })
      } catch (error) {
        await this.store.mutate('原生成果保存失败', draft => {
          const row = draft.nativeRequests.find(row => row.id === stage.id)
          if (active(row)) { row.status = 'save-failed'; row.error = error.message; row.pendingId = error.pendingId }
        }, { undoable: false })
        await this.ctx.mediaDesk.producer?.nativeEnded(stage)
      }
    }
  }

  accept(draft, stage) {
    const result = stage.candidate
    if (stage.kind === 'article') {
      const work = draft.items.find(row => row.id === stage.workId)
      if (!work) throw failure('native/work-missing', 'Work no longer exists')
      if (work.production?.attemptId !== stage.data.planId) throw failure('native/plan-stale', 'The script belongs to another production plan')
      work.noteMetadata = { ...(work.noteMetadata ?? {}), sources: [{ ...(work.url ? { url: work.url } : {}), label: work.source ?? '' }, ...result.sources ?? []] }
      work.production ??= { cover: null, images: [], shots: [] }
      Object.assign(work.production, { article: result.article, aiArticle: result.article, current: true, sources: result.sources ?? [],
        ruleChecks: result.ruleChecks ?? [], engine: stage.actualModels?.at(-1)?.model, nativeStageId: stage.id })
      for (const row of Object.values(work.drafts ?? {})) row.current = false
      if (['idea', 'outline'].includes(work.status)) work.status = 'draft'
    } else if (stage.kind === 'style') {
      const style = normalizeStyle(result, stage.data.name)
      const applied = applyOps(draft, [{ op: 'add_style', ...style }])
      if (applied.errors.length) throw failure('native/style-invalid', applied.errors[0], 400)
      const row = draft.styles.find(row => row.id === applied.receipts[0].target)
      Object.assign(row, { source: stage.data.source, sourceUrls: stage.data.sourceUrls, sampleMaterial: stage.data.sampleMaterial })
      // Saving a style leaves its selection to the user.
    } else if (stage.kind === 'rules') {
      const saved = draft.nativeRequests?.find(row => row.id === stage.id)
      if (saved) saved.pendingReview = result.pendingReview ?? []
      if (result.ruleFiles) {
        this.validateRuleFiles(draft, result.ruleFiles)
        if (saved) saved.ruleIds = result.ruleFiles.map(row => row.id)
        return
      }
      const source = stage.data.learningSource
      const proposals = result.rules.filter((rule, index, rules) => !draft.skills.some(existing => !existing.sample
        && existing.rule.trim() === rule.rule.trim() && (existing.scope ?? '').trim() === (rule.scope ?? '').trim())
        && rules.findIndex(other => other.rule.trim() === rule.rule.trim() && (other.scope ?? '').trim() === (rule.scope ?? '').trim()) === index)
      for (const rule of proposals) if (rule.relatedRuleId && !draft.skills.some(row => !row.sample && row.id === rule.relatedRuleId)) throw failure('native/rules-invalid', 'The related writing rule no longer exists; reread preferences', 409)
      const applied = applyOps(draft, proposals.map(rule => ({ op: 'add_skill', ...rule,
        evidence: source ? `${source.title}\n${rule.evidence}` : rule.evidence,
        source: source ? `${source.id} sha256 ${source.current.sha256}` : '原生复盘', status: 'proposed' })))
      if (applied.errors.length) throw failure('native/rules-invalid', applied.errors[0], 400)
    } else if (stage.kind === 'plan') this.ctx.mediaDesk.producer.acceptPlan(draft, stage)
  }

  /** Stop only owned running work; preserve every pending native input when canceling or starting anew. */
  async cancel(workId, { wait = true, all = false } = {}) {
    const state = await this.store.read()
    const stages = state.nativeRequests?.filter(row => row.workId === workId && (active(row) || row.status === 'cancelled')) ?? []
    await this.store.mutate('取消原生任务', draft => {
      for (const row of draft.nativeRequests ?? []) if (row.workId === workId && active(row)) { row.status = 'cancelled' }
    }, { undoable: false })
    const sessionIds = stages.map(row => row.sessionId).filter(Boolean)
    if (all) sessionIds.push(...this.sessions.associations.filter(row => row.workId === workId && row.active !== false && row.sessionId).map(row => row.sessionId))
    for (const sessionId of new Set(sessionIds)) {
      const resolved = await this.service('sessionController').resolveAgent(sessionId)
      if (all && resolved.error?.code === 'session/not-found') continue
      if (resolved.error) throw resolved.error
      const requests = new Set(stages.filter(row => row.sessionId === sessionId).map(row => row.requestId))
      const agent = resolved.agent
      for (const message of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
        if (requests.has(message.source?.rpcId)) agent.inbox.remove(message.id)
      }
      const claim = this.claims.get(sessionId)
      const owned = requests.has(claim?.requestId)
      if ((owned || all) && agent.status === 'running') { agent.cancel('user', { keepInbox: true }); if (wait) await agent.whenIdle() }
      else if (agent.status === 'running' && !claim) throw failure('native/cancellation-unverified', 'Cannot verify the running input; stop the conversation before restarting production')
    }
  }

  /** Cancel materialized creative Agents and await their current native execution without waking inboxes. */
  async close() {
    this.closing = true
    const agents = [...this.agents.values()]
    for (const agent of agents) if (agent.status === 'running') agent.cancel('user', { keepInbox: true })
    await Promise.all(agents.map(agent => agent.whenIdle()))
  }

  /** Retry saving one completed native candidate, preserving the original turn and external effects. */
  async retry(stageId) {
    const state = await this.store.read()
    const row = state.nativeRequests?.find(row => row.id === stageId)
    if (!row) throw failure('native/stage-missing', 'Native stage not found', 404)
    if (row.status === 'accepted') return { acceptance: state.receipts?.find(receipt => receipt.resultKey === 'stage:' + row.id) }
    if (row.status !== 'save-failed') throw failure('native/stage-stale', 'Only a retained save failure can be retried')
    const resolved = await this.service('sessionController').resolveAgent(row.sessionId)
    if (resolved.error) throw resolved.error
    this.agents.set(row.sessionId, resolved.agent)
    await this.finish(row.sessionId, row.turn)
    const saved = await this.store.read()
    const updated = saved.nativeRequests.find(stage => stage.id === stageId)
    if (updated.status !== 'accepted') throw failure('native/save-failed', updated.error ?? 'Native save could not be accepted')
    return { acceptance: saved.receipts?.find(receipt => receipt.resultKey === 'stage:' + stageId) }
  }

  /** Read an attempt's private service configuration for its owned image workers. */
  async productionSettings(stageId) {
    if (!/^[a-f0-9-]{36}$/.test(stageId)) throw failure('native/stage-invalid', 'Invalid production identity', 400)
    return JSON.parse(await readFile(join(this.store.root, 'native-settings', stageId + '.json'), 'utf8'))
  }
}
