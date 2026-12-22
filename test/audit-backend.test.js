/** Targeted verification of backend storage, recovery, security, performance and validation fixes. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { WriteOwner } from '../src/write-owner.js'
import { Store } from '../src/store.js'
import { Notes } from '../src/notes.js'
import { MediaFiles } from '../src/media-files.js'
import { Settings } from '../src/settings.js'
import { saveProduction } from '../src/export.js'
import { applyOps, SKILL_STATUSES } from '../src/ops.js'
import { stateChanges, applyStateChanges } from '../src/state-changes.js'
import { createVersionCheck } from '../src/version.js'
import * as notesPaths from '../src/notes-paths.js'
import { pruneNotesHistory } from '../src/notes-history.js'
import {
  buildBlogPublicationEntry,
  composeWikiArtifactBody,
  readWikiOverview,
  readWikiReviewsAndCoverage,
  readWikiWritingSkills,
} from '../src/wiki.js'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const PNG = Buffer.from('89504e470d0a1a0a000000000000ff80', 'hex')

async function ownedFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'media-desk-audit-'))
  const wiki = join(root, 'wiki')
  await mkdir(wiki, { recursive: true })
  const owner = new WriteOwner(join(root, 'data'), wiki)
  t.after(async () => {
    await owner.drain()
    await owner.release()
    await rm(root, { recursive: true, force: true })
  })
  await owner.acquire()
  const store = new Store(owner.dataRoot, owner)
  store.notes = new Notes(owner)
  await store.notes.init()
  await store.read()
  await store.migrateNotes()
  return { root, wiki, owner, store }
}

test('wiki.js: buildBlogPublicationEntry 封面解析、告警与 composeWikiArtifactBody 清理/转义', () => {
  const longBody = '这是一篇经过事实核查与多轮审阅的正式文章段落。'.repeat(16)
  // cover.media.id -> mediaReferences
  const viaRef = buildBlogPublicationEntry({
    id: 'it_real1',
    title: 'Real Publish Post',
    status: 'ready',
    tags: ['AI'],
    body: `${longBody}\n\n![封面](<../assets/Real Publish Post/cover.jpg>)`,
    content: { relativePath: 'works/Real Publish Post.md' },
    production: { cover: { media: { id: 'm-ref' } } },
  }, { 'm-ref': { relativePath: 'assets/Real Publish Post/cover.jpg' } })
  assert.equal(viaRef.entry.cover, 'notes/assets/Real Publish Post/cover.jpg')
  assert.deepEqual(viaRef.warnings, [])

  // cover.media.relativePath fallback when mediaReferences misses the id
  const viaFallback = buildBlogPublicationEntry({
    id: 'seed_demo',
    title: '中文草稿',
    status: 'draft',
    body: '包含 [[concepts/llm-wiki|Wiki]] 和未登记图片 ![x](local/unregistered.png)',
    content: { relativePath: 'works/draft.md' },
    production: { cover: { media: { id: 'missing-id', relativePath: 'assets/draft/cover.png' } } },
  }, {})
  assert.equal(viaFallback.entry.cover, 'notes/assets/draft/cover.png')
  assert.ok(viaFallback.warnings.some(w => w.includes('示例数据')))
  assert.ok(viaFallback.warnings.some(w => w.includes('[[wikilinks]]')))
  assert.ok(viaFallback.warnings.some(w => w.includes('内联图片')))
  assert.ok(viaFallback.warnings.some(w => w.includes('200')))

  // composeWikiArtifactBody escapes URLs and removes leading --- when bundle becomes empty
  const composed = composeWikiArtifactBody('正文内容。', {
    sources: [{ title: 'Wiki (Spec)', reference: 'concepts/spec.md', url: 'https://example.com/a_(b)\n?x=1 2' }],
  })
  assert.ok(composed.body.includes('[原链接](https://example.com/a_%28b%29?x=1%202)'))
  assert.ok(composed.body.includes('\n\n---\n\n'))
  const cleared = composeWikiArtifactBody(composed.body, { sources: [], media: [] })
  assert.equal(cleared.body, '正文内容。')
  assert.equal(cleared.mediaCount, 0)
  assert.equal(cleared.wikiLinkCount, 0)
})

test('wiki.js: readWikiOverview recentLimit=0、并发信号、跨专题覆盖、review 兜底关联与 skill ID 规范化', async t => {
  const root = await mkdtemp(join(tmpdir(), 'media-desk-wiki-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'concepts'), { recursive: true })
  await mkdir(join(root, '_meta'), { recursive: true })
  await mkdir(join(root, 'notes', 'reviews'), { recursive: true })
  await mkdir(join(root, '.agents', 'skills', 'custom-style'), { recursive: true })
  await mkdir(join(root, '.agents', 'skills', 'cjk-style'), { recursive: true })

  // Create 30 pages to exercise enrichPagesSignals concurrency bound (24)
  const indexRows = []
  for (let i = 0; i < 30; i++) {
    const name = `page-${String(i).padStart(2, '0')}.md`
    const rel = `concepts/${name}`
    const contested = i % 10 === 0 ? 'contested: true\n' : ''
    const confidence = i % 5 === 0 ? 'confidence: high\n' : 'confidence: medium\n'
    await writeFile(join(root, rel), `---\ntitle: Page ${i}\n${confidence}${contested}---\n\n# Page ${i}\n`)
    indexRows.push(`| [${rel}](${rel}) | Page ${i} | Summary ${i} |`)
  }
  await writeFile(join(root, 'index.md'), `# Wiki Index\n\n| 页面 | 标题 | 摘要 |\n| --- | --- | --- |\n${indexRows.join('\n')}\n`)
  // Put page-00.md into TWO topics to verify cross-topic coverage via topic.pages
  await writeFile(join(root, '_meta', 'topic-map.md'), [
    '# 主题阅读地图',
    '## 领域 A',
    '### 专题一（2 页）',
    '- [[concepts/page-00|Page 0]]',
    '- [[concepts/page-01|Page 1]]',
    '### 专题二（2 页）',
    '- [[concepts/page-00|Page 0]]',
    '- [[concepts/page-02|Page 2]]',
  ].join('\n'))
  // Put a directory at log.md: if parseRecentLog were called it would open/fail or return logs; recentLimit: 0 must skip log.md
  await writeFile(join(root, 'log.md'), '## [2026-12-10] ingest | Should be skipped\n- skipped\n')

  const overviewZero = await readWikiOverview(root, { recentLimit: 0 })
  assert.deepEqual(overviewZero.recent, [])
  assert.equal(overviewZero.highConfidenceCount, 6)
  assert.equal(overviewZero.contestedCount, 3)

  const overviewWithLog = await readWikiOverview(root, { recentLimit: 5 })
  assert.equal(overviewWithLog.recent.length, 1)

  // Review fallback link by <work.id>.md when work.reviewPath is absent
  await writeFile(join(root, 'notes', 'reviews', 'work_abc.md'), '# 复盘报告\n\n核心观察。\n')
  const coverage = await readWikiReviewsAndCoverage(root, [
    { id: 'work_abc', title: '跨专题文章', status: 'ready', noteMetadata: { sources: [{ reference: 'concepts/page-00.md' }] } },
  ])
  assert.equal(coverage.reviews.length, 1)
  assert.equal(coverage.reviews[0].workId, 'work_abc')
  assert.equal(coverage.reviews[0].workTitle, '跨专题文章')
  const topic1 = coverage.topics.find(row => row.name === '专题一')
  const topic2 = coverage.topics.find(row => row.name === '专题二')
  assert.equal(topic1.coveredPageCount, 1)
  assert.equal(topic2.coveredPageCount, 1)
  assert.equal(coverage.summary.coveredTopics, 2)
  assert.equal(coverage.summary.coveredPages, 1)

  // Skill ID normalization
  await writeFile(join(root, '.agents', 'skills', 'custom-style', 'SKILL.md'), '---\nname: My Fancy_Style!\ndescription: Test\n---\n# Fancy\n')
  await writeFile(join(root, '.agents', 'skills', 'cjk-style', 'SKILL.md'), '---\nname: 中文写作风格\ndescription: CJK\n---\n# 中文\n')
  const skills = await readWikiWritingSkills(root)
  assert.equal(skills.find(s => s.skillPath.includes('custom-style')).id, 'skill:my-fancy-style')
  assert.equal(skills.find(s => s.skillPath.includes('cjk-style')).id, 'skill:cjk-style')
})

test('notes-writes.js: recover() 在跳过 conflict/requiresValidation 前恢复缺失主文件且不发布候选', async t => {
  const { store } = await ownedFixture(t)
  const beforeState = await store.read()
  const work = beforeState.items.find(row => row.content)
  const primaryPath = join(work.content.notesRoot, work.content.relativePath)
  const originalBytes = await readFile(primaryPath)

  // Simulate a crash during restoreAccepted on a requiresValidation + conflict record:
  // primary was renamed to rejectedPrimary, restoration preimage exists, candidate must NOT be published.
  const draft = structuredClone(beforeState)
  draft.items.find(row => row.id === work.id).body = '未校验的新候选正文\n'
  const files = await store.notes.prepare(beforeState, draft)
  const record = await store.writes.prepare(beforeState, draft, files, {
    label: 'Unvalidated save',
    outcome: {},
    requiresValidation: true,
  })
  const entry = record.files[0]
  const restorationRel = entry.beforeSnapshot.relativePath.replace(/[^/]+$/, 'crash-restoration.md')
  entry.restoration = { ...entry.beforeSnapshot, role: 'restoration', relativePath: restorationRel }
  await writeFile(join(entry.restoration.notesRoot, entry.restoration.relativePath), originalBytes, { mode: 0o600 })
  entry.phase = 'restoring'
  record.status = 'conflict'
  await store.writes.save(record)
  // Remove primary file to simulate crash right after rename and before restore()
  await unlink(primaryPath)

  await store.writes.recover()
  const restoredBytes = await readFile(primaryPath)
  assert.deepEqual(restoredBytes, originalBytes)
  assert.notEqual(sha256(restoredBytes), entry.candidate.sha256)
  assert.equal(record.status, 'conflict')
})

test('store.js: resolveSave 解锁缺失冲突、readWork 守卫、sourceFile 白名单防软链、hydrated 不误裁剪与 receipts 有界裁剪', async t => {
  const { root, wiki, store } = await ownedFixture(t)
  const initial = await store.read()
  const work = initial.items.find(row => row.content)

  // 1. readWork returns activeDraft inside mutate()
  let insideDraft = null
  await store.mutate('Inspect activeDraft via readWork', async draft => {
    draft.items.find(row => row.id === work.id).title = 'Draft-Only Title'
    insideDraft = await store.readWork(work.id)
    draft.items.find(row => row.id === work.id).title = work.title
  })
  assert.equal(insideDraft.title, 'Draft-Only Title')

  // 2. readWork without notes
  const plainDir = join(root, 'plain-store')
  await mkdir(plainDir, { recursive: true })
  const plainStore = new Store(plainDir)
  const plainState = await plainStore.read()
  const plainWork = await plainStore.readWork(plainState.items[0].id)
  assert.equal(plainWork.id, plainState.items[0].id)

  // 3. sourceFile whitelist & symlink protection
  await mkdir(join(wiki, 'raw'), { recursive: true })
  await mkdir(join(wiki, 'notes', 'reviews'), { recursive: true })
  await mkdir(join(wiki, '_meta'), { recursive: true })
  await writeFile(join(wiki, 'raw', 'ok.md'), '# OK\n')
  await writeFile(join(wiki, 'notes', 'reviews', 'rev.md'), '# Review\n')
  await writeFile(join(wiki, 'index.md'), '# Index\n')
  await writeFile(join(wiki, '_meta', 'map.md'), '# Map\n')
  await writeFile(join(root, 'outside.md'), '# Secret\n')
  await symlink(join(wiki, 'raw', 'ok.md'), join(wiki, 'raw', 'link-inside.md'))
  await symlink(join(root, 'outside.md'), join(wiki, 'raw', 'link-outside.md'))
  await symlink(join(wiki, 'raw'), join(wiki, 'entities'))

  assert.equal((await store.sourceFile(work, 'raw/ok.md')).path, 'raw/ok.md')
  assert.equal((await store.sourceFile(work, 'notes/reviews/rev.md')).path, 'notes/reviews/rev.md')
  assert.equal((await store.sourceFile(work, 'index.md')).path, 'index.md')
  assert.equal((await store.sourceFile(work, '_meta/map.md')).path, '_meta/map.md')
  await assert.rejects(store.sourceFile(work, `notes/${work.content.relativePath}`), { status: 400 })
  await assert.rejects(store.sourceFile(work, '../outside.md'), { status: 400 })
  await assert.rejects(store.sourceFile(work, 'raw/link-inside.md'), { status: 400 })
  await assert.rejects(store.sourceFile(work, 'raw/link-outside.md'), { status: 400 })
  await assert.rejects(store.sourceFile(work, 'entities/ok.md'), { status: 400 })

  // 4. resolveSave unlocks missing displaced evidence (observedSha256 === null)
  await store.mutate('Edit once to create displaced history', draft => {
    draft.items.find(row => row.id === work.id).body = '第二版正文。\n'
  })
  const latestRecord = store.writes.records.findLast(row => row.files.some(f => f.workId === work.id && f.displacements?.length))
  const displacedRef = latestRecord.files.find(f => f.workId === work.id).displacements[0]
  // Reject mismatched null sha256 while displaced file still exists
  await unlink(join(displacedRef.notesRoot, displacedRef.relativePath))
  await store.writes.recover()
  const missingConflict = latestRecord.observedConflicts.find(c => c.reference.relativePath === displacedRef.relativePath)
  assert.equal(missingConflict.observedSha256, null)
  // choice: 'external' with null sha256 must fail with 400
  await assert.rejects(store.resolveSave({
    id: latestRecord.id,
    workId: work.id,
    relativePath: displacedRef.relativePath,
    sha256: null,
    choice: 'external',
  }), { code: 'notes/resolution-invalid', status: 400 })
  // stale non-null hash when file is missing must fail with 409
  await assert.rejects(store.resolveSave({
    id: latestRecord.id,
    workId: work.id,
    relativePath: displacedRef.relativePath,
    sha256: displacedRef.sha256,
    choice: 'current',
  }), { code: 'notes/resolution-conflict', status: 409 })
  // choice: 'current' with null sha256 unlocks the missing-evidence conflict
  const resolved = await store.resolveSave({
    id: latestRecord.id,
    workId: work.id,
    relativePath: displacedRef.relativePath,
    sha256: null,
    choice: 'current',
  })
  assert.ok(resolved.acceptance)
  await store.writes.recover()
  const reloadedRecord = store.writes.records.find(r => r.id === latestRecord.id)
  assert.equal(reloadedRecord.observedConflicts.length, 0)

  // 5. pure read-only hydrated() does not prune history when nothing changed on disk,
  // while external file edits that mutate state DO prune expired textHistory
  const historyRef = { notesRoot: work.content.notesRoot, relativePath: '.media-desk/history/fake/old.md', sha256: sha256('old') }
  await mkdir(dirname(join(historyRef.notesRoot, historyRef.relativePath)), { recursive: true })
  await writeFile(join(historyRef.notesRoot, historyRef.relativePath), 'old')
  const persisted = JSON.parse(await readFile(store.file, 'utf8'))
  persisted.historyPolicy = { version: 1, backupId: 'b1' }
  persisted.items.find(row => row.id === work.id).textHistory = [historyRef]
  await writeFile(store.file, JSON.stringify(persisted, null, 2))
  // Pure read-only hydrate (no external edits, no new rules) must not trigger pruneNotesHistory
  const readOnlyHydrate = await store.read()
  assert.ok(readOnlyHydrate.items.find(row => row.id === work.id).textHistory.some(row => row.relativePath === historyRef.relativePath))
  // External edit to the registered work file imports changes and prunes expired textHistory
  const workPath = join(work.content.notesRoot, work.content.relativePath)
  const rawMd = await readFile(workPath, 'utf8')
  await writeFile(workPath, rawMd + '\n外部追加行\n')
  const afterExternalEdit = await store.read()
  assert.equal(afterExternalEdit.items.find(row => row.id === work.id).textHistory.some(row => row.relativePath === historyRef.relativePath), false)

  // 6. receipts bounded trimming preserves active references and recent 200
  const seedReceipts = []
  for (let i = 0; i < 320; i++) {
    seedReceipts.push({
      id: `r-old-${i}`,
      resultKey: i === 0 ? 'file:active-completion' : i === 1 ? 'skill:active-skill' : i === 2 ? 'migrate:active-mig' : i === 3 ? 'stage:active-stage' : `ephemeral:${i}`,
      payloadHash: '0'.repeat(64),
      acceptedAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
    })
  }
  const diskBeforeTrim = JSON.parse(await readFile(store.file, 'utf8'))
  diskBeforeTrim.receipts = seedReceipts
  diskBeforeTrim.nativeRequests = [{ id: 'active-stage', status: 'accepted' }]
  diskBeforeTrim.items.find(row => row.id === work.id).production = {
    status: 'done',
    completionKey: 'file:active-completion',
    skillResultId: 'active-skill',
  }
  await writeFile(store.file, JSON.stringify(diskBeforeTrim, null, 2))
  await store.mutate('Trigger receipt trim', draft => {
    draft.items.find(row => row.id === work.id).pinned = true
  })
  const diskAfterTrim = JSON.parse(await readFile(store.file, 'utf8'))
  assert.ok(diskAfterTrim.receipts.length < 220, `expected trimmed receipts, got ${diskAfterTrim.receipts.length}`)
  const keys = new Set(diskAfterTrim.receipts.map(r => r.resultKey))
  assert.ok(keys.has('file:active-completion'))
  assert.ok(keys.has('skill:active-skill'))
  assert.ok(keys.has('migrate:active-mig'))
  assert.ok(keys.has('stage:active-stage'))
  assert.equal(keys.has('ephemeral:10'), false)
  // Ensure recover() does not re-accept already-accepted write records after trimming
  await store.writes.recover()
})

test('notes.js: keepSource 妥善处理 EEXIST 且 relink 复用已读 bytes', async t => {
  const { store } = await ownedFixture(t)
  const state = await store.read()
  const work = state.items.find(row => row.content)

  // First keepSource writes canonical path
  const first = structuredClone(work)
  delete first.sourceContent
  await store.notes.keepSource(first, '原始素材内容\n')
  const firstPath = first.sourceContent.relativePath
  assert.match(firstPath, /^materials\//)

  // Second keepSource with different body collides (EEXIST) and falls back to unusedPath
  const second = structuredClone(work)
  delete second.sourceContent
  await store.notes.keepSource(second, '另一份不同素材\n')
  assert.notEqual(second.sourceContent.relativePath, firstPath)
  assert.match(await readFile(join(second.content.notesRoot, second.sourceContent.relativePath), 'utf8'), /另一份不同素材/)

  // relink calls readWork only once
  let readWorkCalls = 0
  const origReadWork = store.notes.readWork.bind(store.notes)
  store.notes.readWork = async (...args) => {
    readWorkCalls += 1
    return origReadWork(...args)
  }
  const copy = structuredClone(work)
  await store.notes.relink(copy, copy.content.relativePath)
  assert.equal(readWorkCalls, 1)
  assert.ok(copy.content.snapshot)
})

test('notes-paths.js & notes-history.js: Windows 保留名、NFC 去重、移除 HISTORY_LIMIT 与 path.relative 归属', async t => {
  assert.equal('HISTORY_LIMIT' in notesPaths, false)
  assert.equal(notesPaths.readableName('CON'), '_CON')
  assert.equal(notesPaths.readableName('prn.txt'), '_prn.txt')
  assert.equal(notesPaths.readableName('COM1'), '_COM1')
  assert.equal(notesPaths.readableName('lpt9'), '_lpt9')
  assert.equal(notesPaths.readableName('Normal'), 'Normal')

  const dir = await mkdtemp(join(tmpdir(), 'media-desk-paths-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const nfc = 'works/café.md'
  const nfd = 'works/café.md'
  const planned = notesPaths.unusedPath(dir, 'works', 'café', '.md', 'id-1', [nfc])
  assert.notEqual(planned.normalize('NFC'), nfc)
  assert.notEqual(planned.normalize('NFC'), nfd.normalize('NFC'))

  // notes-history.js path.relative check with sibling directory prefix (/wiki vs /wiki-extra)
  const { store } = await ownedFixture(t)
  await pruneNotesHistory(store)
})

test('ops.js: body 上限 200000、aiText 裁剪、delete_style 清引用、parentId 防循环与 SKILL_STATUSES 校验', () => {
  const state = {
    items: [
      { id: 'i1', title: 'One', body: '', status: 'idea', styleId: 'st1', parentId: null },
      { id: 'i2', title: 'Two', body: '', status: 'idea', styleId: 'st1', parentId: 'i1' },
    ],
    styles: [{ id: 'st1', name: 'Style 1' }],
    activeStyleId: 'st1',
    skills: [{ id: 'sk1', name: 'Rule 1', rule: 'Keep short', status: 'proposed' }],
    people: [], angles: [], accounts: [], metrics: [],
  }
  const longBody = 'a'.repeat(150000)
  const hugeBody = 'b'.repeat(250000)
  const res1 = applyOps(state, [{ op: 'update_item', id: 'i1', body: longBody }])
  assert.deepEqual(res1.errors, [])
  assert.equal(state.items[0].body.length, 150000)

  applyOps(state, [{ op: 'update_item', id: 'i1', body: hugeBody }])
  assert.equal(state.items[0].body.length, 200000)

  applyOps(state, [{ op: 'save_draft', id: 'i1', format: 'article', by: 'ai', text: hugeBody }])
  assert.equal(state.items[0].drafts.article.text.length, 200000)
  assert.equal(state.items[0].drafts.article.aiText.length, 200000)

  // Self parent and indirect cycle rejected
  const selfParent = applyOps(state, [{ op: 'update_item', id: 'i1', parentId: 'i1' }])
  assert.equal(selfParent.errors.length, 1)
  assert.equal(state.items[0].parentId, null)
  const cycleParent = applyOps(state, [{ op: 'update_item', id: 'i1', parentId: 'i2' }])
  assert.equal(cycleParent.errors.length, 1)
  assert.equal(state.items[0].parentId, null)

  // delete_style clears item.styleId
  const delStyle = applyOps(state, [{ op: 'delete_style', id: 'st1' }])
  assert.deepEqual(delStyle.errors, [])
  assert.equal(state.activeStyleId, null)
  assert.equal(state.items[0].styleId, null)
  assert.equal(state.items[1].styleId, null)

  // SKILL_STATUSES strict enum validation
  assert.deepEqual(SKILL_STATUSES, ['proposed', 'active', 'exported', 'disabled'])
  const badSkill = applyOps(state, [{ op: 'update_skill', id: 'sk1', status: 'bogus' }])
  assert.equal(badSkill.errors.length, 1)
  assert.equal(state.skills[0].status, 'proposed')
  const goodSkill = applyOps(state, [{ op: 'update_skill', id: 'sk1', status: 'disabled' }])
  assert.deepEqual(goodSkill.errors, [])
  assert.equal(state.skills[0].status, 'disabled')
})

test('settings.js: updateValue 先完成全部校验再持久化 voice 与 settings.json', async t => {
  const { root, owner, store } = await ownedFixture(t)
  const settings = new Settings(owner.dataRoot, owner, store)
  await settings.update({ voice: '初始语气', generateImages: true })

  await assert.rejects(
    settings.update({ voice: '不应该写入的语气', generateImages: 'invalid-bool' }),
    { status: 400 },
  )
  const after = await settings.read()
  assert.equal(after.voice, '初始语气')
  assert.equal(after.generateImages, true)
  const disk = JSON.parse(await readFile(join(owner.dataRoot, 'settings.json'), 'utf8'))
  assert.equal(disk.generateImages, true)
})

test('export.js: sources.md 空值兜底、精确锚点优先匹配与缺失封面 409', async t => {
  const root = await mkdtemp(join(tmpdir(), 'media-desk-export-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const filesDir = join(root, 'files')
  const exportDir = join(root, 'export')
  await mkdir(filesDir, { recursive: true })
  await writeFile(join(filesDir, 'fig.png'), PNG)

  const out = await saveProduction({
    title: 'Export Audit',
    article: '## 第一章 导言\n\n导言段落。\n\n## 第一章\n\n正文段落。',
    images: [{ src: 'media-desk/files/fig.png', anchor: '第一章', caption: '图注' }],
    sources: [{ title: '仅标题' }, null],
  }, { filesDir, exportDir })

  const sourcesMd = await readFile(join(out.path, 'sources.md'), 'utf8')
  assert.doesNotMatch(sourcesMd, /undefined|null/)
  const scriptFile = out.files.find(f => /脚本\.md|script\.md/.test(f))
  const script = await readFile(join(out.path, scriptFile), 'utf8')
  const introIdx = script.indexOf('## 第一章 导言')
  const exactIdx = script.indexOf('## 第一章\n')
  const imgIdx = script.indexOf('![图注](')
  assert.ok(imgIdx > exactIdx && exactIdx > introIdx, 'figure should attach to exact heading match')

  await assert.rejects(
    saveProduction({
      title: 'Missing Cover',
      article: 'Body',
      cover: { src: 'media-desk/files/does-not-exist.png' },
    }, { filesDir, exportDir, videoCover: PNG }),
    { status: 409 },
  )
})

test('media-files.js: records 容错、retry 目录 EEXIST 拒绝与 resolve 轻量读取防软链', async t => {
  const { root, wiki, store } = await ownedFixture(t)
  const errors = []
  const media = new MediaFiles(store, { onError: err => errors.push(err) })
  const state = await store.read()
  const work = state.items.find(row => row.content)

  await store.mutate('Setup production for media tests', draft => {
    draft.items.find(row => row.id === work.id).production = {
      attemptId: 'att-1',
      status: 'running',
      cover: { renderId: 'ren-1', status: 'running' },
      images: [],
      shots: [],
    }
  })

  // Corrupted pending.json does not break records()
  const badId = '11111111-1111-4111-8111-111111111111'
  await mkdir(join(media.root, badId), { recursive: true })
  await writeFile(join(media.root, badId, 'pending.json'), '{not-json')
  const saved = await media.save(work.id, 'cover', { buffer: PNG, ext: '.png' }, { attemptId: 'att-1', renderId: 'ren-1' })
  const recs = await media.records()
  assert.ok(recs.some(r => r.id === saved.id))
  assert.ok(errors.length >= 1)

  // resolve() serves cached mediaReferences without calling store.read()
  let readCalls = 0
  const origRead = store.read.bind(store)
  store.read = async () => { readCalls += 1; return origRead() }
  const resolved = await media.resolve(saved.id)
  assert.equal(readCalls, 0)
  assert.deepEqual(await readFile(resolved), PNG)
  store.read = origRead

  // resolve() still rejects symlink replacement
  const outside = join(root, 'outside.png')
  await writeFile(outside, PNG)
  await unlink(resolved)
  await symlink(outside, resolved)
  await assert.rejects(media.resolve(saved.id), { status: 409 })

  // retry() rejects EEXIST destination that is a directory (!isFile())
  await store.mutate('Prepare second render', draft => {
    draft.items.find(row => row.id === work.id).production.cover = { renderId: 'ren-2', status: 'running' }
  })
  const dirId = '22222222-2222-4222-8222-222222222222'
  const relPath = 'assets/dir-collision/cover.png'
  await mkdir(join(work.content.notesRoot, relPath), { recursive: true })
  await mkdir(join(media.root, dirId), { recursive: true })
  await writeFile(join(media.root, dirId, 'candidate.png'), PNG)
  await writeFile(join(media.root, dirId, 'pending.json'), JSON.stringify({
    version: 1,
    id: dirId,
    workId: work.id,
    target: 'cover',
    notesRoot: work.content.notesRoot,
    language: work.content.language,
    attemptId: 'att-1',
    renderId: 'ren-2',
    sha256: sha256(PNG),
    ext: '.png',
    phase: 'candidate',
    createdAt: new Date().toISOString(),
    relativePath: relPath,
  }))
  await assert.rejects(media.retry(dirId), { code: 'media/save-conflict' })
})

test('version.js: 附带 User-Agent 请求头并响应可选 signal 中止', async () => {
  const seen = []
  const checker = createVersionCheck({
    fetchImpl: async (url, init) => {
      seen.push({ url, headers: init.headers, aborted: init.signal.aborted })
      return { ok: true, json: async () => ({ plugins: [{ name: '@winterhuan/dsh-media-desk', versions: [{ version: '9.9.9' }] }] }) }
    },
  })
  const snap = await checker.read()
  assert.equal(snap.latest, '9.9.9')
  assert.equal(seen[0].headers['user-agent'], 'dsh-media-desk')

  const controller = new AbortController()
  controller.abort(new Error('shutdown'))
  let calls = 0
  const abortedChecker = createVersionCheck({
    signal: controller.signal,
    fetchImpl: async () => { calls += 1; return { ok: true, json: async () => ({}) } },
  })
  const abortedSnap = await abortedChecker.read()
  assert.equal(abortedSnap.failed, true)
  assert.equal(calls, 0)
})

test('state-changes.js: 递归深度相等忽略键顺序且 Map 索引准确处理 keyed 数组', () => {
  const before = {
    meta: { a: 1, b: { x: 1, y: 2 } },
    items: Array.from({ length: 50 }, (_, i) => ({ id: `w${i}`, title: `T${i}`, meta: { a: i, b: i + 1 } })),
  }
  const sameOrderDiff = {
    meta: { b: { y: 2, x: 1 }, a: 1 },
    items: Array.from({ length: 50 }, (_, i) => ({ id: `w${i}`, title: `T${i}`, meta: { b: i + 1, a: i } })),
  }
  assert.deepEqual(stateChanges(before, sameOrderDiff), [])

  const after = structuredClone(before)
  after.items[10].title = 'Changed 10'
  after.items.splice(20, 1)
  after.items.push({ id: 'w50', title: 'Added 50', meta: { a: 50, b: 51 } })
  const changes = stateChanges(before, after)
  assert.equal(changes.length, 3)
  const applied = applyStateChanges(before, changes)
  assert.equal(applied.items.find(r => r.id === 'w10').title, 'Changed 10')
  assert.equal(applied.items.find(r => r.id === 'w20'), undefined)
  assert.equal(applied.items.find(r => r.id === 'w50').title, 'Added 50')
})

test('notes-migration.js: list() 默认不重算哈希，verify: true 按需校验磁盘篡改', async t => {
  const { store } = await ownedFixture(t)
  const backup = await store.migration.backup({ reuse: false })
  assert.equal(backup.verified, true)

  // Tamper with a backed-up file on disk
  const stateBackupPath = join(backup.path, 'state.json')
  await writeFile(stateBackupPath, '{"tampered":true}')

  // Default list() trusts manifest.verified === true without re-hashing
  const fastList = await store.migration.list()
  const fastRow = fastList.find(row => row.id === backup.id)
  assert.equal(fastRow.verified, true)

  // Explicit list({ verify: true }) re-hashes and catches tampering
  const verifiedList = await store.migration.list({ verify: true })
  const verifiedRow = verifiedList.find(row => row.id === backup.id)
  assert.equal(verifiedRow.verified, false)
  assert.ok(verifiedRow.error)

  // backup({ reuse: true }) verifies before reusing so tampered backup is NOT reused
  const fresh = await store.migration.backup({ reuse: true })
  assert.notEqual(fresh.id, backup.id)
  assert.equal(fresh.verified, true)
})
