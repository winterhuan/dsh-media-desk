import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildBlogPublicationEntry, buildWikiSource, composeWikiArtifactBody, deriveWikiLinks, readWikiOverview, readWikiPagePreview, readWikiWritingSkills, searchWikiPages } from '../src/wiki.js'
import { hostRuntime } from './fixtures/host-runtime.js'

async function populateSampleWiki(wiki) {
  await mkdir(join(wiki, 'concepts'), { recursive: true })
  await mkdir(join(wiki, 'entities'), { recursive: true })
  await mkdir(join(wiki, 'comparisons'), { recursive: true })
  await mkdir(join(wiki, 'raw', 'articles'), { recursive: true })
  await writeFile(join(wiki, 'concepts', 'llm-wiki.md'), `---
title: LLM Wiki
created: 2026-12-01
updated: 2026-12-07
type: concept
tags: [llm, agent, knowledge-management]
sources: [raw/articles/karpathy.md]
confidence: medium
---

# LLM Wiki

用相互链接的 Markdown 持续维护知识库。
`)
  await writeFile(join(wiki, 'concepts', 'agent-memory.md'), `---
title: Agent 记忆系统
created: 2026-12-02
updated: 2026-12-09
type: concept
tags: [agent, memory]
sources: [raw/articles/memory.md]
confidence: high
---

# Agent 记忆系统

区分工作记忆、跨会话记忆与知识库检索。
`)
  await writeFile(join(wiki, 'comparisons', 'llm-wiki-vs-rag.md'), `---
title: LLM Wiki 与 RAG 的比较
created: 2026-12-03
updated: 2026-12-08
type: comparison
tags: [llm, comparison]
sources: [raw/articles/karpathy.md]
confidence: medium
---

# 比较

RAG 每次查询现找，Wiki 提前综合。
`)
  await writeFile(join(wiki, 'raw', 'articles', 'karpathy.md'), `---
source_url: https://example.com/karpathy-llm-wiki
ingested: 2026-12-01
sha256: deadbeef
---

Karpathy LLM Wiki original notes.
`)
  await writeFile(join(wiki, 'index.md'), `# Wiki 索引

> 最后更新：2026-12-10 | 页面总数：3

已完成 1 份 Raw 文件的摄取。

## 按主题阅读

| 主题 | 阅读路径 | 页数 |
|---|---|---:|
| 知识管理 | [[concepts/llm-wiki\\|LLM Wiki]] → [[comparisons/llm-wiki-vs-rag\\|与 RAG 比较]] | 2 |
| Agent 工程 | [[concepts/agent-memory\\|Agent 记忆系统]] | 1 |

## 概念

- [[concepts/agent-memory|Agent 记忆系统]] — 区分工作记忆与跨会话记忆。
- [[concepts/llm-wiki|LLM Wiki]] — 用相互链接的 Markdown 持续维护知识库。

## 比较

- [[comparisons/llm-wiki-vs-rag|LLM Wiki 与 RAG 的比较]] — 比较提前综合与查询时检索。
`)
  await writeFile(join(wiki, 'log.md'), `# Wiki 日志

## [2026-12-08] ingest | 摄取 LLM Wiki 与 RAG 对比
- 新增 \`concepts/llm-wiki.md\` 与 \`comparisons/llm-wiki-vs-rag.md\`，参考 \`raw/articles/karpathy.md\`。

## [2026-12-09] ingest | 整理 Agent 记忆系统
- 更新 [[concepts/agent-memory|Agent 记忆系统]]，补充工作记忆边界。
`)
}

async function invoke(handler, method, path, body = undefined) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = `/media-desk/${path}`
  req.headers = { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-origin' }
  let payload = ''
  const headers = {}
  let resolveDone
  const done = new Promise(resolve => { resolveDone = resolve })
  const res = {
    statusCode: 200,
    setHeader: (k, v) => { headers[k.toLowerCase()] = v },
    end: chunk => { if (chunk) payload += String(chunk); resolveDone() },
  }
  await Promise.all([handler(req, res), done])
  return { status: res.statusCode, headers, json: payload ? JSON.parse(payload) : null }
}

test('readWikiOverview、searchWikiPages 与 buildWikiSource 正确读取 Wiki 索引、日志与安全边界', async () => {
  const wiki = await mkdtemp(join(tmpdir(), 'media-desk-wiki-unit-'))
  try {
    await populateSampleWiki(wiki)
    const overview = await readWikiOverview(wiki, { recentLimit: 5 })
    assert.equal(overview.available, true)
    assert.equal(overview.updated, '2026-12-10')
    assert.equal(overview.pageCount, 3)
    assert.equal(overview.rawCount, 1)
    assert.equal(overview.topics.length, 2)
    assert.equal(overview.pages.length, 3)
    assert.equal(overview.pages.find(p => p.path === 'concepts/llm-wiki.md')?.topic, '知识管理')
    assert.equal(overview.recent.length, 2)
    assert.equal(overview.recent[0].action, 'ingest')
    assert.deepEqual(overview.recent[0].refs, ['concepts/agent-memory.md'])
    assert.ok(overview.recent[1].refs.includes('raw/articles/karpathy.md'))

    const search = await searchWikiPages(wiki, '记忆 跨会话', { limit: 4 })
    assert.equal(search.results[0].path, 'concepts/agent-memory.md')

    const byTopic = await searchWikiPages(wiki, '', { topic: '知识管理', limit: 10 })
    assert.equal(byTopic.results.length, 2)

    const built = await buildWikiSource(wiki, 'raw/articles/karpathy.md')
    assert.equal(built.source.reference, 'raw/articles/karpathy.md')
    assert.equal(built.source.url, 'https://example.com/karpathy-llm-wiki')
    assert.equal(built.source.date, '2026-12-01')

    const preview = await readWikiPagePreview(wiki, 'concepts/llm-wiki.md')
    assert.equal(preview.title, 'LLM Wiki')
    assert.ok(preview.text.includes('持续维护知识库'))

    await assert.rejects(() => buildWikiSource(wiki, '../secret.md'), /Wiki path/)
    await assert.rejects(() => buildWikiSource(wiki, 'notes/works/a.md'), /Wiki path/)
  } finally {
    await rm(wiki, { recursive: true, force: true })
  }
})

test('Host Wiki 接口支持预览、从 Wiki 创建选题、追加关联来源并在成稿时注入来源提示', async () => {
  const prevHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'media-desk-wiki-home-'))
  process.env.DSH_HOME = home
  const runtime = await hostRuntime()
  try {
    await populateSampleWiki(runtime.wiki)

    const ov = await invoke(runtime.handler, 'GET', 'wiki/overview?recent=5')
    assert.equal(ov.status, 200)
    assert.equal(ov.json.available, true)
    assert.equal(ov.json.pages.length, 3)

    const sr = await invoke(runtime.handler, 'GET', 'wiki/search?q=RAG&limit=4')
    assert.equal(sr.status, 200)
    assert.equal(sr.json.results[0].path, 'comparisons/llm-wiki-vs-rag.md')

    const prev = await invoke(runtime.handler, 'POST', 'wiki/preview', { path: 'concepts/llm-wiki.md' })
    assert.equal(prev.status, 200)
    assert.equal(prev.json.title, 'LLM Wiki')

    const created = await invoke(runtime.handler, 'POST', 'wiki/work', {
      title: '用 LLM Wiki 重塑内容创作闭环',
      body: '结合知识库与工作台讲解创作工作流。',
      paths: ['concepts/llm-wiki.md', 'comparisons/llm-wiki-vs-rag.md'],
    })
    assert.equal(created.status, 200)
    assert.equal(created.json.sourcesCount, 2)
    const work = created.json.state.items.find(row => row.id === created.json.id)
    assert.ok(work?.content?.relativePath)
    assert.equal(work.noteMetadata.sources.length, 2)
    assert.equal(work.noteMetadata.sources[0].reference, 'concepts/llm-wiki.md')
    assert.equal(work.noteMetadata.sources[1].reference, 'comparisons/llm-wiki-vs-rag.md')

    // 作品落盘在 Wiki notes/works/ 中且能通过 notes/source 读回 Wiki 来源原文
    const diskText = await readFile(join(work.content.notesRoot, work.content.relativePath), 'utf8')
    assert.ok(diskText.includes('concepts/llm-wiki.md'))
    const sourceRes = await invoke(runtime.handler, 'POST', 'notes/source', { id: work.id, index: 0 })
    assert.equal(sourceRes.status, 200)
    assert.ok(sourceRes.json.text.includes('持续维护知识库'))

    // 追加关联新的 Wiki 页面并去重
    const attached = await invoke(runtime.handler, 'POST', 'wiki/attach', {
      id: work.id,
      paths: ['concepts/llm-wiki.md', 'concepts/agent-memory.md'],
      expectedContent: { [work.id]: { revision: work.content.revision, sha256: work.content.sha256 } },
    })
    assert.equal(attached.status, 200)
    assert.equal(attached.json.added, 1)
    const updatedWork = attached.json.state.items.find(row => row.id === work.id)
    assert.equal(updatedWork.noteMetadata.sources.length, 3)

    // 校验 Producer.start 会将预关联 Wiki 来源注入阶段指令
    let capturedInstruction = ''
    runtime.ctx.mediaDesk.producer.native = {
      request: async (_kind, _id, instructions) => {
        capturedInstruction = instructions
        return { reused: false }
      },
    }
    await runtime.ctx.mediaDesk.producer.start(work.id, { format: 'article', withImages: false })
    assert.ok(capturedInstruction.includes('concepts/llm-wiki.md'))
    assert.ok(capturedInstruction.includes('concepts/agent-memory.md'))

    // 校验 frontmatter 自动派生 Obsidian wikiLinks
    const updatedDisk = await readFile(join(updatedWork.content.notesRoot, updatedWork.content.relativePath), 'utf8')
    assert.ok(updatedDisk.includes('wikiLinks:'))
    assert.ok(updatedDisk.includes('[[concepts/llm-wiki|LLM Wiki]]'))
    assert.ok(updatedDisk.includes('[[concepts/agent-memory|Agent 记忆系统]]'))

    // 保存发布链接并写入 frontmatter
    const pubRes = await invoke(runtime.handler, 'POST', 'ops', {
      label: '保存发布链接',
      ops: [{ op: 'update_item', id: work.id, publishedUrl: 'https://winter-notes.pages.dev/wiki-loop' }],
      expectedContent: { [work.id]: { revision: updatedWork.content.revision, sha256: updatedWork.content.sha256 } },
    })
    assert.equal(pubRes.status, 200)
    const afterPub = pubRes.json.state.items.find(row => row.id === work.id)
    assert.equal(afterPub.publishedUrl, 'https://winter-notes.pages.dev/wiki-loop')
    const pubDisk = await readFile(join(afterPub.content.notesRoot, afterPub.content.relativePath), 'utf8')
    assert.ok(pubDisk.includes('publishedUrl: https://winter-notes.pages.dev/wiki-loop'))

    // 写入配图与 Wiki 关联区块，且重复执行幂等不破坏正文
    const bundled1 = await invoke(runtime.handler, 'POST', 'wiki/bundle', {
      id: work.id,
      expectedContent: { [work.id]: { revision: afterPub.content.revision, sha256: afterPub.content.sha256 } },
    })
    assert.equal(bundled1.status, 200)
    assert.equal(bundled1.json.wikiLinkCount, 3)
    const afterBundle1 = bundled1.json.state.items.find(row => row.id === work.id)
    assert.ok(afterBundle1.body.includes('## 参考与 Wiki 关联'))
    assert.ok(afterBundle1.body.includes('[[concepts/llm-wiki|LLM Wiki]]'))
    assert.ok(afterBundle1.body.includes('结合知识库与工作台讲解创作工作流。'))

    const bundled2 = await invoke(runtime.handler, 'POST', 'wiki/bundle', {
      id: work.id,
      expectedContent: { [work.id]: { revision: afterBundle1.content.revision, sha256: afterBundle1.content.sha256 } },
    })
    assert.equal(bundled2.status, 200)
    const afterBundle2 = bundled2.json.state.items.find(row => row.id === work.id)
    assert.equal(afterBundle2.body.split('<!-- media-desk:wiki-bundle:start -->').length, 2)

    // 生成博客选稿条目
    const blogRes = await invoke(runtime.handler, 'POST', 'wiki/blog-entry', { id: work.id })
    assert.equal(blogRes.status, 200)
    assert.ok(blogRes.json.entry.source.startsWith('notes/works/'))
    assert.ok(blogRes.json.entry.description.includes('结合知识库与工作台'))
    assert.ok(Array.isArray(blogRes.json.warnings) && blogRes.json.warnings.length > 0)

    // 显式沉淀到 Wiki：通过原生会话派发受控指令
    let promotedPrompt = ''
    runtime.ctx.mediaDesk.nativeSessions.open = async () => ({ sessionId: 'session-test-promote' })
    runtime.ctx.mediaDesk.nativeSessions.service = () => ({
      prompt: async req => { promotedPrompt = req.content[0].text },
    })
    const promoteRes = await invoke(runtime.handler, 'POST', 'wiki/promote', {
      id: work.id,
      mode: 'synthesis',
      note: '重点沉淀 RAG 与 LLM Wiki 的工程边界对比',
      expectedContent: { [work.id]: { revision: afterBundle2.content.revision, sha256: afterBundle2.content.sha256 } },
    })
    assert.equal(promoteRes.status, 200)
    assert.equal(promoteRes.json.mode, 'synthesis')
    assert.ok(promotedPrompt.includes('SCHEMA.md'))
    assert.ok(promotedPrompt.includes('AGENTS.md'))
    assert.ok(promotedPrompt.includes('重点沉淀 RAG 与 LLM Wiki 的工程边界对比'))
  } finally {
    await runtime.close()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await rm(home, { recursive: true, force: true })
  }
})

test('deriveWikiLinks、composeWikiArtifactBody 与 buildBlogPublicationEntry 覆盖纯函数边界', () => {
  const links = deriveWikiLinks([
    { title: 'LLM Wiki', reference: 'concepts/llm-wiki.md' },
    { title: 'Duplicate', reference: 'concepts/llm-wiki.md' },
    { title: 'Outside', reference: 'notes/works/foo.md' },
  ])
  assert.deepEqual(links, ['[[concepts/llm-wiki|LLM Wiki]]'])

  const composed = composeWikiArtifactBody('正文段落。', {
    media: [{ label: '封面', relativePath: 'assets/测试作品/cover.jpg' }],
    sources: [{ title: 'LLM Wiki', reference: 'concepts/llm-wiki.md', date: '2026-12-07', limitations: 'Wiki concept' }],
  })
  assert.equal(composed.mediaCount, 1)
  assert.equal(composed.wikiLinkCount, 1)
  assert.ok(composed.body.includes('![封面](<../assets/测试作品/cover.jpg>)'))
  assert.ok(composed.body.includes('[[concepts/llm-wiki|LLM Wiki]]'))

  const blog = buildBlogPublicationEntry({
    id: 'it_demo1234',
    title: 'Wiki Creative Loop',
    status: 'ready',
    tags: ['AI', '知识管理'],
    body: '这是一篇经过完整审阅与事实核查的正式文章。'.repeat(20),
    content: { relativePath: 'works/Wiki Creative Loop.md' },
    production: { cover: { mediaId: 'm1' } },
  }, { m1: { relativePath: 'assets/Wiki Creative Loop/cover.jpg' } })
  assert.equal(blog.entry.source, 'notes/works/Wiki Creative Loop.md')
  assert.equal(blog.entry.slug, 'wiki-creative-loop')
  assert.equal(blog.entry.cover, 'notes/assets/Wiki Creative Loop/cover.jpg')
  assert.equal(blog.warnings.length, 0)
})

test('适配 _meta/topic-map.md、contested/high 信号、动态写作 Skill 发现、统一风格控制面与先拟提纲', async () => {
  const prevHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'media-desk-wiki-unified-'))
  process.env.DSH_HOME = home
  const runtime = await hostRuntime()
  try {
    await populateSampleWiki(runtime.wiki)
    await mkdir(join(runtime.wiki, '_meta'), { recursive: true })
    await writeFile(join(runtime.wiki, 'concepts', 'llm-wiki.md'), `---
title: LLM Wiki
created: 2026-12-01
updated: 2026-12-13
type: concept
tags: [llm, knowledge-management]
sources: [raw/articles/karpathy.md]
confidence: medium
contested: true
---

# LLM Wiki
`)
    await writeFile(join(runtime.wiki, '_meta', 'topic-map.md'), `# 主题阅读地图

## AI 与 Agent

### 知识管理（2 页）

- [[concepts/llm-wiki|LLM Wiki]]
- [[comparisons/llm-wiki-vs-rag|LLM Wiki 与 RAG 的比较]]

### 上下文与记忆（1 页）

- [[concepts/agent-memory|Agent 记忆系统]]
`)
    // 动态写作 Skill：llm-wiki 与 content-research-writer 应被排除，article-writer 与 human-writing 应被发现
    for (const [slug, md] of [
      ['llm-wiki', '---\nname: llm-wiki\ndescription: knowledge base\n---\n# LLM Wiki\n'],
      ['content-research-writer', '---\nname: content-research-writer\ndescription: bridge\n---\n# Bridge\n'],
      ['article-writer', '---\nname: article-writer\ndescription: 非虚构写作\n---\n# 中文非虚构写作\n'],
      ['human-writing', '---\nname: human-writing\ndescription: 活人感写作\n---\n# 活人感写作\n'],
    ]) {
      await mkdir(join(runtime.wiki, '.agents', 'skills', slug), { recursive: true })
      await writeFile(join(runtime.wiki, '.agents', 'skills', slug, 'SKILL.md'), md)
    }
    await mkdir(join(runtime.wiki, '.agents', 'skills', 'human-writing', 'scripts'), { recursive: true })
    await writeFile(join(runtime.wiki, '.agents', 'skills', 'human-writing', 'scripts', 'check_prose.py'), 'print("ok")\n')

    const overview = await readWikiOverview(runtime.wiki)
    assert.equal(overview.topics.length, 2)
    assert.equal(overview.topics[0].name, '知识管理')
    assert.equal(overview.topics[1].name, '上下文与记忆')
    assert.equal(overview.contestedCount, 1)
    assert.equal(overview.highConfidenceCount, 1)
    assert.equal(overview.pages.find(p => p.path === 'concepts/llm-wiki.md')?.contested, true)
    assert.equal(overview.pages.find(p => p.path === 'concepts/agent-memory.md')?.confidence, 'high')

    const skills = await readWikiWritingSkills(runtime.wiki)
    assert.deepEqual(skills.map(s => s.id), ['skill:article-writer', 'skill:human-writing'])
    assert.equal(skills[1].checkerScript, '.agents/skills/human-writing/scripts/check_prose.py')

    // GET /media-desk/state 返回动态发现的 wikiSkills
    const stateRes = await invoke(runtime.handler, 'GET', 'state')
    assert.equal(stateRes.status, 200)
    assert.deepEqual(stateRes.json.wikiSkills.map(s => s.id), ['skill:article-writer', 'skill:human-writing'])

    // set_style 支持直接将 skill:human-writing 设为全局默认风格
    const setRes = await invoke(runtime.handler, 'POST', 'ops', {
      label: '设为默认风格',
      ops: [{ op: 'set_style', id: 'skill:human-writing' }],
    })
    assert.equal(setRes.status, 200)
    assert.equal(setRes.json.state.activeStyleId, 'skill:human-writing')

    // 创建作品并验证 Producer.start 独占注入 human-writing 与 check_prose.py 检查器
    const created = await invoke(runtime.handler, 'POST', 'wiki/work', {
      title: '用活人感拆解 LLM Wiki',
      paths: ['concepts/llm-wiki.md'],
    })
    assert.equal(created.status, 200)
    const work = created.json.state.items.find(row => row.id === created.json.id)

    let capturedInstruction = ''
    runtime.ctx.mediaDesk.producer.native = {
      request: async (_kind, _id, instructions) => {
        capturedInstruction = instructions
        return { reused: false }
      },
    }
    await runtime.ctx.mediaDesk.producer.start(work.id, { format: 'article', withImages: false })
    assert.ok(capturedInstruction.includes('human-writing'))
    assert.ok(capturedInstruction.includes('check_prose.py'))
    assert.ok(capturedInstruction.includes('wiki-lint.py query'))

    // 验证 POST /media-desk/wiki/outline 派发 content-research-writer 拟纲指令且不修改正文
    let outlinePrompt = ''
    runtime.ctx.mediaDesk.nativeSessions.open = async () => ({ sessionId: 'session-test-outline' })
    runtime.ctx.mediaDesk.nativeSessions.service = () => ({
      prompt: async req => { outlinePrompt = req.content[0].text },
    })
    const outlineRes = await invoke(runtime.handler, 'POST', 'wiki/outline', {
      id: work.id,
      format: 'article',
      expectedContent: { [work.id]: { revision: work.content.revision, sha256: work.content.sha256 } },
    })
    assert.equal(outlineRes.status, 200)
    assert.ok(outlinePrompt.includes('content-research-writer'))
    assert.ok(outlinePrompt.includes('concepts/llm-wiki.md'))
    assert.ok(outlinePrompt.includes('Do NOT edit the work manuscript file'))
  } finally {
    await runtime.close()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await rm(home, { recursive: true, force: true })
  }
})
