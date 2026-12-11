// 只读读取绑定 Wiki 的索引、主题阅读路径、近期日志与知识页元数据。
// 不写入或修改任何 Wiki 知识文件，仅作为 Media Desk 选题与来源关联的只读投影。
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { parseDocument } from 'yaml'

const KNOWLEDGE_DIRS = new Set(['entities', 'concepts', 'comparisons', 'queries'])
const ALLOWED_PREFIXES = ['entities/', 'concepts/', 'comparisons/', 'queries/', 'raw/']
const MAX_SOURCE_BYTES = 4 * 1024 * 1024
const LOG_TAIL_BYTES = 128 * 1024
const SECTION_TYPE = {
  实体: 'entity',
  概念: 'concept',
  比较: 'comparison',
  查询: 'query',
  entities: 'entity',
  concepts: 'concept',
  comparisons: 'comparison',
  queries: 'query',
}

function normalizeRelPath(raw) {
  let clean = String(raw || '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/#.*$/, '')
  if (!clean) return ''
  if (!clean.endsWith('.md')) clean += '.md'
  return clean
}

function isAllowedWikiPath(relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes('..') || !relPath.endsWith('.md')) return false
  return ALLOWED_PREFIXES.some(prefix => relPath.startsWith(prefix))
}

function typeFromPath(relPath) {
  if (relPath.startsWith('entities/')) return 'entity'
  if (relPath.startsWith('concepts/')) return 'concept'
  if (relPath.startsWith('comparisons/')) return 'comparison'
  if (relPath.startsWith('queries/')) return 'query'
  if (relPath.startsWith('raw/')) return 'raw'
  return 'page'
}

function decodeFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { metadata: {}, body: text }
  try {
    const doc = parseDocument(match[1], { uniqueKeys: false, customTags: [] })
    const metadata = doc.toJS({ maxAliasCount: 0 })
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
      return { metadata, body: text.slice(match[0].length) }
    }
  } catch {
    // 容错非标准元数据，回退为正文提取标题
  }
  return { metadata: {}, body: text.slice(match[0].length) }
}

function headingTitle(body, fallback) {
  const match = /^\s*#\s+(.+)$/m.exec(body)
  return match ? match[1].trim() : fallback
}

function extractWikilinks(text) {
  const links = []
  const re = /\[\[([^\]]+)\]\]/g
  let m
  while ((m = re.exec(text)) !== null) {
    const inner = m[1].replaceAll('\\|', '|')
    const sep = inner.indexOf('|')
    const target = (sep >= 0 ? inner.slice(0, sep) : inner).trim()
    const label = (sep >= 0 ? inner.slice(sep + 1) : target).trim()
    const rel = normalizeRelPath(target)
    if (isAllowedWikiPath(rel)) links.push({ path: rel, label })
  }
  return links
}

function parseIndexMarkdown(text) {
  const updatedMatch = /最后更新[：:]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(text)
    ?? /Last updated[：:]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i.exec(text)
  const pageCountMatch = /页面总数[：:]\s*(\d+)/.exec(text)
    ?? /Total pages[：:]\s*(\d+)/i.exec(text)
  const rawCountMatch = /(\d+)\s*份\s*Raw/i.exec(text)

  const topics = []
  const topicByPath = new Map()
  const pages = []
  const seenPages = new Set()

  let section = null
  let inTopicTable = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const h2 = /^##\s+(.+)$/.exec(line)
    if (h2) {
      const name = h2[1].trim()
      inTopicTable = /按主题阅读|Reading by topic|Topic/i.test(name)
      section = SECTION_TYPE[name] ?? SECTION_TYPE[name.toLowerCase()] ?? null
      continue
    }
    if (inTopicTable && line.startsWith('|')) {
      const cells = line.split(/(?<!\\)\|/).slice(1, -1).map(c => c.trim())
      if (cells.length >= 2 && !/^[-:\s]+$/.test(cells[0]) && !/^(主题|Topic)$/i.test(cells[0])) {
        const topicName = cells[0]
        const links = extractWikilinks(cells[1])
        const count = Number.parseInt(cells[2] || '', 10) || links.length
        if (topicName && links.length) {
          topics.push({ name: topicName, count, pages: links })
          for (const link of links) {
            if (!topicByPath.has(link.path)) topicByPath.set(link.path, topicName)
          }
        }
      }
      continue
    }
    if (section && /^[-*]\s+\[\[/.test(line)) {
      const match = /^[-*]\s+\[\[([^\]]+)\]\](?:\s*(?:—|--|-|:|：)\s*(.*))?$/.exec(line)
      if (!match) continue
      const inner = match[1].replaceAll('\\|', '|')
      const sep = inner.indexOf('|')
      const target = (sep >= 0 ? inner.slice(0, sep) : inner).trim()
      const title = (sep >= 0 ? inner.slice(sep + 1) : basename(target, '.md')).trim()
      const rel = normalizeRelPath(target)
      if (!isAllowedWikiPath(rel) || seenPages.has(rel)) continue
      seenPages.add(rel)
      pages.push({
        path: rel,
        type: section,
        title,
        summary: (match[2] || '').trim(),
        topic: topicByPath.get(rel) || '',
      })
    }
  }

  // 若有主题表中出现但分区未列出的页面，补齐到 pages
  for (const topic of topics) {
    for (const link of topic.pages) {
      if (seenPages.has(link.path)) continue
      seenPages.add(link.path)
      pages.push({
        path: link.path,
        type: typeFromPath(link.path),
        title: link.label || basename(link.path, '.md'),
        summary: '',
        topic: topic.name,
      })
    }
  }

  return {
    updated: updatedMatch?.[1] ?? null,
    pageCount: pageCountMatch ? Number.parseInt(pageCountMatch[1], 10) : pages.length,
    rawCount: rawCountMatch ? Number.parseInt(rawCountMatch[1], 10) : null,
    topics,
    pages,
  }
}

async function scanKnowledgeFallback(root) {
  const pages = []
  for (const dir of KNOWLEDGE_DIRS) {
    let entries = []
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const rel = `${dir}/${entry.name}`
      let title = basename(entry.name, '.md')
      try {
        const text = await readFile(join(root, rel), 'utf8')
        const { metadata, body } = decodeFrontmatter(text)
        title = typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : headingTitle(body, title)
      } catch {
        // 保持文件名兜底
      }
      pages.push({ path: rel, type: typeFromPath(rel), title, summary: '', topic: '' })
    }
  }
  pages.sort((a, b) => a.path.localeCompare(b.path))
  return { updated: null, pageCount: pages.length, rawCount: null, topics: [], pages }
}

async function readTailUtf8(filePath, maxBytes = LOG_TAIL_BYTES) {
  let handle
  try {
    handle = await open(filePath, 'r')
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0) return ''
    const start = Math.max(0, info.size - maxBytes)
    const length = info.size - start
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, start)
    let text = buffer.toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      if (nl >= 0) text = text.slice(nl + 1)
    }
    return text
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  } finally {
    await handle?.close()
  }
}

async function existingWikiPath(root, candidate) {
  const rel = normalizeRelPath(candidate)
  if (!isAllowedWikiPath(rel)) return null
  try {
    const resolved = await realpath(resolve(root, rel))
    const checked = relative(root, resolved).replaceAll('\\', '/')
    if (!isAllowedWikiPath(checked)) return null
    const info = await stat(resolved)
    return info.isFile() ? checked : null
  } catch {
    return null
  }
}

async function parseRecentLog(root, limit = 12) {
  const text = await readTailUtf8(join(root, 'log.md'))
  if (!text) return []
  const chunks = text.split(/(?=^##\s+\[\d{4}-\d{2}-\d{2}\])/m).map(s => s.trim()).filter(Boolean)
  const entries = []
  for (let i = chunks.length - 1; i >= 0 && entries.length < limit; i--) {
    const chunk = chunks[i]
    const head = /^##\s+\[(\d{4}-\d{2}-\d{2})\]\s+([^\s|]+)\s*\|\s*(.+)$/.exec(chunk.split(/\r?\n/, 1)[0])
    if (!head) continue
    const body = chunk.slice(chunk.indexOf('\n') + 1).trim()
    const firstBullet = body.split(/\r?\n/).find(line => line.trim().startsWith('- '))?.replace(/^-\s+/, '').trim() ?? ''
    const refCandidates = new Set()
    for (const link of extractWikilinks(chunk)) refCandidates.add(link.path)
    const pathRe = /(?:^|[\s`('"(（])((?:entities|concepts|comparisons|queries|raw)\/[A-Za-z0-9._/-]+\.md)(?=$|[\s`)'")）:,;，。；])/gm
    let m
    while ((m = pathRe.exec(chunk)) !== null) refCandidates.add(m[1])
    const refs = []
    for (const candidate of refCandidates) {
      if (refs.length >= 12) break
      const verified = await existingWikiPath(root, candidate)
      if (verified) refs.push(verified)
    }
    entries.push({
      date: head[1],
      action: head[2].trim(),
      subject: head[3].trim(),
      summary: firstBullet.slice(0, 220),
      refs,
    })
  }
  return entries
}

/**
 * Resolve and verify a safe Markdown path inside the bound Wiki root.
 * @param {string} wikiRoot - Bound Wiki directory.
 * @param {string} relativePath - Relative path like `concepts/llm-wiki.md`.
 * @returns {Promise<{root: string, path: string, fullPath: string}>}
 */
export async function resolveWikiFile(wikiRoot, relativePath) {
  if (typeof wikiRoot !== 'string' || !wikiRoot.trim()) {
    throw Object.assign(new Error('Bound Wiki directory is not configured'), { status: 400 })
  }
  const root = await realpath(wikiRoot).catch(error => {
    if (error.code === 'ENOENT') throw Object.assign(new Error('Bound Wiki directory not found'), { status: 404 })
    throw error
  })
  const rel = normalizeRelPath(relativePath)
  if (!isAllowedWikiPath(rel)) {
    throw Object.assign(new Error('Wiki path must be a Markdown file under entities/, concepts/, comparisons/, queries/ or raw/'), { status: 400 })
  }
  const fullPath = await realpath(resolve(root, rel)).catch(error => {
    if (error.code === 'ENOENT') throw Object.assign(new Error(`Wiki file not found: ${rel}`), { status: 404 })
    throw error
  })
  const checked = relative(root, fullPath).replaceAll('\\', '/')
  if (!isAllowedWikiPath(checked)) {
    throw Object.assign(new Error('Wiki file resolves outside the allowed Wiki directories'), { status: 400 })
  }
  const info = await stat(fullPath)
  if (!info.isFile() || info.size > MAX_SOURCE_BYTES) {
    throw Object.assign(new Error('Wiki file is not a readable Markdown file'), { status: 400 })
  }
  return { root, path: checked, fullPath }
}

/**
 * Read bound Wiki overview: topics, knowledge pages and recent log entries.
 * @param {string} wikiRoot - Bound Wiki directory.
 * @param {{recentLimit?: number}} [options]
 */
export async function readWikiOverview(wikiRoot, { recentLimit = 12 } = {}) {
  let root
  try {
    root = await realpath(wikiRoot)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { wikiRoot, available: false, updated: null, pageCount: 0, rawCount: null, topics: [], pages: [], recent: [] }
    }
    throw error
  }
  let parsed
  try {
    const indexText = await readFile(join(root, 'index.md'), 'utf8')
    parsed = parseIndexMarkdown(indexText)
    if (!parsed.pages.length) parsed = await scanKnowledgeFallback(root)
  } catch (error) {
    if (error.code === 'ENOENT') parsed = await scanKnowledgeFallback(root)
    else throw error
  }
  const recent = await parseRecentLog(root, Math.max(1, Math.min(30, recentLimit)))
  return { wikiRoot: root, available: true, ...parsed, recent }
}

function queryTokens(query) {
  const clean = String(query || '').trim().toLowerCase()
  if (!clean) return []
  const tokens = new Set()
  for (const part of clean.split(/[\s,，。！？、;；:/()（）【】[\]「」"'`·]+/).filter(Boolean)) {
    if (part.length >= 2) tokens.add(part)
    // 中文长短语拆 2-gram 提升召回
    if (/[一-鿿]{3,}/.test(part)) {
      const cjk = part.replace(/[^一-鿿]/g, '')
      for (let i = 0; i + 1 < cjk.length && tokens.size < 24; i++) {
        tokens.add(cjk.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

/**
 * Search indexed Wiki pages by title, topic, path and summary.
 * @param {string} wikiRoot
 * @param {string} query
 * @param {{limit?: number, topic?: string}} [options]
 */
export async function searchWikiPages(wikiRoot, query, { limit = 12, topic = '' } = {}) {
  const overview = await readWikiOverview(wikiRoot, { recentLimit: 1 })
  if (!overview.available) return { query, available: false, results: [] }
  const max = Math.max(1, Math.min(50, Number(limit) || 12))
  const clean = String(query || '').trim().toLowerCase()
  const tokens = queryTokens(clean)
  const pool = topic ? overview.pages.filter(page => page.topic === topic) : overview.pages
  if (!clean) return { query, available: true, results: pool.slice(0, max) }

  const scored = []
  for (const page of pool) {
    const title = page.title.toLowerCase()
    const path = page.path.toLowerCase()
    const summary = page.summary.toLowerCase()
    const topicName = page.topic.toLowerCase()
    let score = 0
    if (title.includes(clean)) score += 16
    if (path.includes(clean)) score += 10
    if (topicName.includes(clean)) score += 8
    if (summary.includes(clean)) score += 6
    let hits = 0
    for (const token of tokens) {
      let matched = false
      if (title.includes(token)) { score += 5; matched = true }
      if (path.includes(token)) { score += 3; matched = true }
      if (topicName.includes(token)) { score += 3; matched = true }
      if (summary.includes(token)) { score += 2; matched = true }
      if (matched) hits += 1
    }
    if (score > 0) scored.push({ ...page, score: score + hits })
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return { query, available: true, results: scored.slice(0, max) }
}

/**
 * Build a validated Media Desk source entry from a Wiki Markdown page.
 * @param {string} wikiRoot
 * @param {string} relativePath
 */
export async function buildWikiSource(wikiRoot, relativePath) {
  const { path, fullPath } = await resolveWikiFile(wikiRoot, relativePath)
  const text = await readFile(fullPath, 'utf8')
  const { metadata, body } = decodeFrontmatter(text)
  const fallbackTitle = basename(path, '.md')
  const title = (typeof metadata.title === 'string' && metadata.title.trim())
    ? metadata.title.trim().slice(0, 120)
    : headingTitle(body, fallbackTitle).slice(0, 120)
  const rawDate = metadata.updated ?? metadata.created ?? metadata.ingested ?? ''
  const date = typeof rawDate === 'string'
    ? rawDate.trim().slice(0, 32)
    : rawDate instanceof Date && !Number.isNaN(rawDate.getTime()) ? rawDate.toISOString().slice(0, 10) : ''
  const type = typeof metadata.type === 'string' && metadata.type.trim() ? metadata.type.trim() : typeFromPath(path)
  const confidence = typeof metadata.confidence === 'string' && metadata.confidence.trim() ? metadata.confidence.trim() : ''
  const parts = [`Wiki ${type}`]
  if (confidence) parts.push(`confidence: ${confidence}`)
  if (metadata.contested === true) parts.push('contested')
  const limitations = parts.join(' · ')
  const rawUrl = typeof metadata.source_url === 'string' ? metadata.source_url.trim() : ''
  let url
  try {
    if (rawUrl && ['http:', 'https:'].includes(new URL(rawUrl).protocol)) url = rawUrl
  } catch {
    url = undefined
  }
  const tags = Array.isArray(metadata.tags)
    ? metadata.tags.filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim()).slice(0, 8)
    : []
  return {
    path,
    type,
    tags,
    source: {
      title,
      reference: path,
      date,
      limitations,
      ...(url ? { url } : {}),
    },
  }
}

/**
 * Read a bounded preview of a Wiki page for workbench inspection before picking.
 * @param {string} wikiRoot
 * @param {string} relativePath
 * @param {number} [maxChars=24000]
 */
export async function readWikiPagePreview(wikiRoot, relativePath, maxChars = 24000) {
  const { path, fullPath } = await resolveWikiFile(wikiRoot, relativePath)
  const text = await readFile(fullPath, 'utf8')
  const { metadata, body } = decodeFrontmatter(text)
  const title = (typeof metadata.title === 'string' && metadata.title.trim())
    ? metadata.title.trim()
    : headingTitle(body, basename(path, '.md'))
  const truncated = text.length > maxChars
  return {
    path,
    title,
    text: truncated ? text.slice(0, maxChars) : text,
    truncated,
  }
}
