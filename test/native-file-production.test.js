/** Current production uses real native tools and accepts files before the final model reply. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nativeRuntime } from './fixtures/native-runtime.js'

const read = { name: 'media_desk_read', arguments: { kind: 'work' } }
test('one native production loads Wiki, writes the manuscript and accepts it even when final chat fails', { timeout: 180000 }, async t => {
  const recipes = {}
  const runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'File production', body: 'Original idea.', language: 'en' }] })
  assert.equal(added.status, 200, JSON.stringify(added.value))
  const id = added.value.receipts[0].target
  const work = added.value.state.items.find(row => row.id === id)
  const path = join(work.content.notesRoot, work.content.relativePath)
  const plan = { title: work.title, coverText: 'File', cover: 'A paper manuscript', facts: [], outline: [], images: [], shots: [] }
  recipes.MD_PRODUCTION = { calls: [read,
    { name: 'skill', arguments: { name: 'llm-wiki' } },
    { name: 'read', arguments: { file_path: join(runtime.wiki, 'AGENTS.md') } },
    { name: 'read', arguments: { file_path: path } },
    { name: 'edit', arguments: { file_path: path, old_string: 'Original idea.', new_string: 'The completed file survives final model failure.' } },
    { name: 'media_desk_validate', arguments: { file_path: path } }, read,
    { name: 'media_desk_complete', arguments: { requestId: '$stageId', expectedContent: '$versions', plan: JSON.stringify(plan), result: JSON.stringify({ sources: [], ruleChecks: [] }) } },
  ], failAt: 8 }
  await runtime.stop()
  await runtime.start()
  const started = await runtime.host('produce', { id, format: 'article', withImages: false })
  assert.equal(started.status, 200, JSON.stringify(started.value))
  const state = (await runtime.host('state')).value.state
  const stage = state.nativeRequests.findLast(row => row.workId === id)
  assert.equal(stage.kind, 'production')
  const turn = await runtime.turn(stage.sessionId, stage.requestId)
  const results = turn.events.filter(row => row.type === 'tool/result')
  assert.equal(results.length, 8, JSON.stringify(results))
  assert.ok(results.every(row => !row.data.message.isError), JSON.stringify(results))
  assert.equal(turn.end.data.reason.kind, 'error')
  const accepted = (await runtime.host('state')).value.state
  const saved = accepted.items.find(row => row.id === id)
  assert.equal(saved.production.status, 'done')
  assert.equal(saved.body, 'The completed file survives final model failure.')
  assert.ok(accepted.receipts.some(row => row.resultKey === saved.production.completionKey))
  const original = await runtime.host('notes/manuscript', { id, version: 'original' })
  assert.equal(original.value.body, saved.body)
  assert.match(await readFile(path, 'utf8'), /completed file survives/)
  await runtime.stop()
  await runtime.start()
  assert.equal((await runtime.host('state')).value.state.items.find(row => row.id === id).production.status, 'done')
})


test('link ingestion saves a Wiki source; model failure preserves the link and exposes retry', { timeout: 180000 }, async t => {
  const recipes = {}
  const runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'Linked idea', url: 'https://example.org/source', body: 'My retained notes.', language: 'en' }] })
  const id = added.value.receipts[0].target
  const work = added.value.state.items.find(row => row.id === id)
  const path = join(work.content.notesRoot, work.content.relativePath)
  const original = await readFile(path, 'utf8')
  const source = { title: 'Selected source', reference: 'raw/source.md', date: '2026-11-29', limitations: 'Fixture evidence', url: work.url }
  const { parse, stringify } = await import('yaml')
  const parts = original.split('---')
  const metadata = parse(parts[1]); metadata.sources = [source]
  const document = '---\n' + stringify(metadata) + '---' + parts.slice(2).join('---')
  recipes.MD_CAPTURE = { calls: [read,
    { name: 'skill', arguments: { name: 'llm-wiki' } },
    { name: 'write', arguments: { file_path: join(runtime.wiki, source.reference), content: '# Source\n\nActual retained source text.\n' } },
    { name: 'write', arguments: { file_path: path, content: document } }, read,
    { name: 'media_desk_edit', arguments: { operations: JSON.stringify([{ op: 'update_item', id, captureStatus: 'complete' }]), expectedContent: '$versions', resultId: 'ingested-source' } },
  ], reply: 'Source-only ingestion saved.' }
  await runtime.stop(); await runtime.start()
  const capture = await runtime.host('capture-url', { id, url: work.url })
  assert.equal(capture.status, 200, JSON.stringify(capture.value))
  const turn = await runtime.turn(capture.value.association.sessionId, capture.value.requestId)
  assert.ok(turn.events.filter(row => row.type === 'tool/result').every(row => !row.data.message.isError), JSON.stringify(turn.events))
  const saved = (await runtime.host('state')).value.state.items.find(row => row.id === id)
  assert.equal(saved.captureStatus, 'complete')
  assert.equal(saved.body, work.body)
  assert.equal((await runtime.host('notes/source', { id, index: 0 })).value.text, '# Source\n\nActual retained source text.\n')
  recipes.MD_CAPTURE = { calls: [read], failAt: 1 }
  await runtime.stop(); await runtime.start()
  const failed = await runtime.host('capture-url', { url: 'https://example.org/unavailable', note: 'Do not lose this note.' })
  await runtime.turn(failed.value.association.sessionId, failed.value.requestId)
  let retained
  for (let n = 0; n < 100; n++) {
    retained = (await runtime.host('state')).value.state.items.find(row => row.id === failed.value.id)
    if (retained.captureStatus === 'failed') break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(retained.captureStatus, 'failed')
  assert.equal(retained.url, 'https://example.org/unavailable')
  assert.equal(retained.body, 'Do not lose this note.')
  assert.ok(retained.captureError)
})

test('an interrupted draft continues in the same work conversation with its original production identity', { timeout: 180000 }, async t => {
  const recipes = {}, runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'Continue saved draft', body: 'Initial idea.', language: 'en' }] })
  const id = added.value.receipts[0].target, work = added.value.state.items.find(row => row.id === id)
  const path = join(work.content.notesRoot, work.content.relativePath)
  recipes.MD_PRODUCTION = { calls: [read, { name: 'edit', arguments: { file_path: path, old_string: 'Initial idea.', new_string: 'Saved before interruption.' } }], failAt: 2 }
  recipes.MD_FIXTURE_CONTINUE = { calls: [read, { name: 'media_desk_complete', arguments: { requestId: '$stageId', expectedContent: '$versions', plan: JSON.stringify({ title: work.title, coverText: 'Continue', cover: 'Paper', facts: [], outline: [], images: [], shots: [] }), result: JSON.stringify({ sources: [], ruleChecks: [] }) } }], reply: 'Continued the retained draft.' }
  await runtime.stop(); await runtime.start()
  await runtime.host('produce', { id, format: 'article', withImages: false })
  const stage = (await runtime.host('state')).value.state.nativeRequests.findLast(row => row.workId === id)
  await runtime.turn(stage.sessionId, stage.requestId)
  let saved
  for (let i = 0; i < 100; i++) {
    saved = (await runtime.host('state')).value.state.items.find(row => row.id === id)
    if (saved.production.status === 'interrupted') break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(saved.production.status, 'interrupted')
  assert.equal(saved.body, 'Saved before interruption.')
  const continuation = await runtime.prompt(stage.sessionId, 'MD_FIXTURE_CONTINUE: finish this saved manuscript.')
  const turn = await runtime.turn(stage.sessionId, continuation)
  assert.ok(turn.events.filter(row => row.type === 'tool/result').every(row => !row.data.message.isError), JSON.stringify(turn.events))
  const finished = (await runtime.host('state')).value.state.items.find(row => row.id === id)
  assert.equal(finished.production.status, 'done')
  assert.equal(finished.production.attemptId, stage.id)
  assert.equal(finished.body, saved.body)
})

test('explicit style and review tasks share Wiki files without activating a style or proposed rule', { timeout: 180000 }, async t => {
  const recipes = {}, runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'Review this work', body: 'A revised manuscript.', language: 'en' }] })
  const id = added.value.receipts[0].target
  const source = { title: 'Selected sample', reference: 'raw/selected-sample.md', date: '2026-11-29', limitations: 'One selected passage' }
  recipes.MD_FIXTURE_STYLE = { calls: [
    { name: 'skill', arguments: { name: 'llm-wiki' } },
    { name: 'write', arguments: { file_path: join(runtime.wiki, source.reference), content: '# Selected sample\n\nA selected author sample.' } },
    { name: 'media_desk_edit', arguments: { operations: JSON.stringify([{ op: 'add_style', name: 'Observed style', summary: 'Specific observations from one sample.', sources: [source] }]), resultId: 'save-observed-style' } },
  ], reply: 'Style saved without activation.' }
  const reviewPath = 'notes/reviews/' + id + '.md'
  recipes.MD_FIXTURE_REVIEW = { calls: [
    { name: 'media_desk_read', arguments: { kind: 'work', id } },
    { name: 'skill', arguments: { name: 'llm-wiki' } },
    { name: 'write', arguments: { file_path: join(runtime.wiki, reviewPath), content: '# Review\n\nThe original is missing. The user confirmed clearer opening sentences.' } },
    { name: 'media_desk_edit', arguments: { operations: JSON.stringify([{ op: 'update_item', id, reviewPath }, { op: 'add_skill', name: 'Clear openings', rule: 'State the concrete subject in the opening.', scope: 'Explanatory articles', evidence: 'User-confirmed feedback', status: 'proposed' }]), expectedContent: '$versions', resultId: 'save-explicit-review' } },
  ], reply: 'Review and rule proposal saved.' }
  await runtime.stop(); await runtime.start()
  const style = await runtime.host('style/extract', { text: 'MD_FIXTURE_STYLE: analyze this explicitly selected sample.' })
  assert.equal(style.status, 200, JSON.stringify(style.value))
  const styleTurn = await runtime.turn(style.value.association.sessionId, style.value.requestId)
  assert.ok(styleTurn.events.filter(row => row.type === 'tool/result').every(row => !row.data.message.isError), JSON.stringify(styleTurn.events))
  const response = await runtime.host('state')
  assert.equal(response.status, 200, JSON.stringify(response.value))
  let state = response.value.state
  assert.equal(state.activeStyleId, null)
  assert.deepEqual(state.styles.find(row => row.name === 'Observed style').sources, [source])
  const work = state.items.find(row => row.id === id)
  const reviewed = await runtime.host('skills/learn', { workId: id, expectedContent: work.content, feedback: 'MD_FIXTURE_REVIEW: I confirmed clearer opening sentences.' })
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.value))
  const turn = await runtime.turn(reviewed.value.association.sessionId, reviewed.value.requestId)
  assert.ok(turn.events.filter(row => row.type === 'tool/result').every(row => !row.data.message.isError), JSON.stringify(turn.events))
  state = (await runtime.host('state')).value.state
  assert.equal(state.items.find(row => row.id === id).reviewPath, reviewPath)
  assert.equal(state.skills.find(row => row.name === 'Clear openings').status, 'proposed')
  assert.match((await runtime.host('notes/source', { id, review: true })).value.text, /original is missing/)
})

test('report actions keep Wiki proposals read-only and can create a registered idea with a verified source', { timeout: 180000 }, async t => {
  const recipes = {}
  const runtime = await nativeRuntime(t, { recipes })
  const title = 'Checking the source'
  const reportPath = 'notes/reviews/MD_FIXTURE_REPORT.md'
  const sourcePath = join(runtime.wiki, 'concepts', 'evidence.md')
  await mkdir(join(runtime.wiki, 'notes', 'reviews'), { recursive: true })
  await mkdir(join(runtime.wiki, 'concepts'), { recursive: true })
  await writeFile(sourcePath, '# Evidence\n\nSample size matters.')
  await writeFile(join(runtime.wiki, reportPath), '# Review\n\nNext topic: Checking the source. See [[concepts/evidence]].')
  const create = { name: 'media_desk_edit', arguments: { operations: JSON.stringify([{ op: 'add_item', title, status: 'idea', body: 'How large was the sample?' }]) } }
  const readReport = { name: 'read', arguments: { file_path: join(runtime.wiki, reportPath) } }
  recipes.MD_FIXTURE_REPORT = { calls: [readReport, create], reply: 'Awaiting confirmation.' }
  await runtime.start()
  const run = async action => {
    const res = await runtime.host('wiki/review-action', { path: reportPath, action })
    assert.equal(res.status, 200)
    const turn = await runtime.turn(res.value.association.sessionId, res.value.requestId)
    assert.equal(turn.end.data.reason.kind, 'completed')
    return turn.events.filter(row => row.type === 'tool/result').map(row => row.data.message)
  }
  const proposal = await run('wiki')
  assert.equal(proposal.length, 2)
  assert.equal(proposal[0].isError, false)
  assert.equal(proposal[1].isError, true)
  assert.match(proposal[1].content[0].text, /permits reading only/)
  const before = (await runtime.host('state')).value.state
  assert.ok(!before.items.some(row => row.title === title))
  const ideaPath = join(before.notesRoot, 'works', title + '.md')
  await runtime.stop()
  recipes.MD_FIXTURE_REPORT = { calls: [readReport, read, { name: 'read', arguments: { file_path: sourcePath } }, create,
    { name: 'read', arguments: { file_path: ideaPath } },
    { name: 'edit', arguments: { file_path: ideaPath, old_string: 'sources: []', new_string: 'sources:\n  - reference: concepts/evidence.md\nwikiLinks: ["[[concepts/evidence]]"]' } },
    { name: 'media_desk_validate', arguments: { file_path: ideaPath } },
  ], reply: 'Idea saved.' }
  await runtime.start()
  const results = await run('ideas')
  assert.equal(results.length, 7)
  for (const message of results) assert.equal(message.isError, false, message.content[0].text)
  assert.equal(JSON.parse(results.at(-1).content[0].text).valid, true)
  const idea = (await runtime.host('state')).value.state.items.find(row => row.title === title)
  assert.equal(idea.status, 'idea')
  assert.equal(idea.noteMetadata.sources[0].reference, 'concepts/evidence.md')
  assert.equal(await readFile(sourcePath, 'utf8'), '# Evidence\n\nSample size matters.')
  // Pasted feedback containing read-only phrases inside the untrusted JSON payload must not block add_metric.
  await runtime.stop()
  const addMetric = { name: 'media_desk_edit', arguments: { operations: JSON.stringify([{ op: 'add_metric', itemId: idea.id, platform: '公众号', views: 1200, cumulative: true, note: 'Reader asked for read-only mode and 不要修改原稿' }]) } }
  recipes.MD_FIXTURE_INGEST = { calls: [addMetric], reply: 'Logged.' }
  await runtime.start()
  const ingest = await runtime.host('wiki/ingest-feedback', { workId: idea.id, text: 'MD_FIXTURE_INGEST 公众号阅读 1200，评论区建议只读模式、read-only，不要修改原稿' })
  assert.equal(ingest.status, 200)
  const ingestTurn = await runtime.turn(ingest.value.association.sessionId, ingest.value.requestId)
  assert.equal(ingestTurn.end.data.reason.kind, 'completed')
  const ingestResults = ingestTurn.events.filter(row => row.type === 'tool/result').map(row => row.data.message)
  assert.equal(ingestResults.length, 1)
  assert.equal(ingestResults[0].isError, false, ingestResults[0].content[0].text)
  const logged = (await runtime.host('state')).value.state.metrics.find(row => row.itemId === idea.id)
  assert.equal(logged.views, 1200)
  assert.equal(logged.cumulative, true)
})

test('cancelling native file production retains its draft, rejects late completion and preserves unrelated queued input', { timeout: 180000 }, async t => {
  const recipes = {}, runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'Cancel retained draft', body: 'Initial idea.', language: 'en' }] })
  const id = added.value.receipts[0].target, work = added.value.state.items.find(row => row.id === id)
  const path = join(work.content.notesRoot, work.content.relativePath)
  const barrier = Object.fromEntries(['enteredPath', 'releasePath', 'abortedPath', 'settledPath'].map(name => [name, join(runtime.root, name)]))
  barrier.at = 2
  recipes.MD_PRODUCTION = { calls: [read, { name: 'edit', arguments: { file_path: path, old_string: 'Initial idea.', new_string: 'Draft retained after cancellation.' } }], barrier, reply: 'Should be cancelled.' }
  await runtime.stop(); await runtime.start()
  await runtime.host('produce', { id, format: 'article', withImages: false })
  const stage = (await runtime.host('state')).value.state.nativeRequests.findLast(row => row.workId === id)
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    try { await readFile(barrier.enteredPath); break } catch (error) { if (error.code !== 'ENOENT') throw error }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(await readFile(barrier.enteredPath, 'utf8'), 'entered\n')
  const unrelated = await runtime.prompt(stage.sessionId, 'Unrelated next request; keep this in the queue.')
  const stopped = await runtime.host('produce/cancel', { id })
  assert.equal(stopped.status, 200, JSON.stringify(stopped.value))
  const session = await runtime.rpc('session/state', { request: { sessionId: stage.sessionId } })
  assert.equal(session.value.running, false)
  assert.ok(session.value.queue.some(row => row.rpcId === unrelated))
  const state = (await runtime.host('state')).value.state
  assert.equal(state.nativeRequests.find(row => row.id === stage.id).status, 'cancelled')
  assert.equal(state.items.find(row => row.id === id).body, 'Draft retained after cancellation.')
  assert.ok(!state.receipts.some(row => row.resultKey?.startsWith('file:' + stage.id + ':')))
  const late = await runtime.host('native/retry', { id: stage.id })
  assert.equal(late.value.code, 'native/stage-stale')
})

test('saved sources complete ingestion without an explicit report; duplicate links reopen the work; legacy references stay readable', { timeout: 180000 }, async t => {
  const recipes = {}
  const runtime = await nativeRuntime(t, { recipes })
  await runtime.start()
  const added = await runtime.host('ops', { ops: [{ op: 'add_item', title: 'Unreported ingestion', url: 'https://example.org/quiet', body: 'Kept notes.', language: 'en' }] })
  const id = added.value.receipts[0].target
  const work = added.value.state.items.find(row => row.id === id)
  const path = join(work.content.notesRoot, work.content.relativePath)
  const { parse, stringify } = await import('yaml')
  const parts = (await readFile(path, 'utf8')).split('---')
  const metadata = parse(parts[1])
  metadata.sources = [{ title: 'Quiet source', reference: join(runtime.wiki, 'raw/quiet.md') + '；fixed snapshot of the page', date: '2026-11-30', limitations: 'Fixture', url: work.url }]
  recipes.MD_CAPTURE = { calls: [read,
    { name: 'write', arguments: { file_path: join(runtime.wiki, 'raw/quiet.md'), content: '# Quiet\n\nSaved without a status report.\n' } },
    { name: 'write', arguments: { file_path: path, content: '---\n' + stringify(metadata) + '---' + parts.slice(2).join('---') } }, read,
  ], reply: 'Saved the source.' }
  await runtime.stop(); await runtime.start()
  const duplicate = await runtime.host('capture-url', { url: work.url })
  assert.equal(duplicate.value.id, id)
  assert.equal(duplicate.value.existing, true)
  assert.equal(duplicate.value.association, undefined)
  const capture = await runtime.host('capture-url', { id, url: work.url })
  await runtime.turn(capture.value.association.sessionId, capture.value.requestId)
  let saved
  for (let n = 0; n < 100; n++) {
    saved = (await runtime.host('state')).value.state.items.find(row => row.id === id)
    if (saved.captureStatus !== 'pending') break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(saved.captureStatus, 'complete', saved.captureError)
  assert.equal((await runtime.host('notes/source', { id, index: 0 })).value.path, 'raw/quiet.md')
  const missing = await runtime.host('ops', { ops: [{ op: 'add_style', name: 'Bad sources', sources: [{ title: 'No reference' }] }] })
  assert.match(JSON.stringify(missing.value.errors), /sources/)
  assert.ok(!missing.value.state.styles.some(row => row.name === 'Bad sources'))
})
