// 只读读取绑定 Wiki 的索引、主题阅读路径、近期日志与知识页元数据。
// 不写入或修改任何 Wiki 知识文件，仅作为 Media Desk 选题与来源关联的只读投影。
import { constants } from 'node:fs'
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { tr } from './i18n.js'
import { BUNDLE_END, BUNDLE_START, stripManagedBundle } from './review.js'

const KNOWLEDGE_DIRS = new Set(['entities', 'concepts', 'comparisons', 'queries'])
const ALLOWED_PREFIXES = ['entities/', 'concepts/', 'comparisons/', 'queries/', 'raw/']
const NON_WRITING_SKILLS = new Set(['llm-wiki', 'content-research-writer'])
const WRITING_SKILL_ORDER = ['article-writer', 'human-writing', 'khazix-writer']
const MAX_SOURCE_BYTES = 4 * 1024 * 1024
const LOG_TAIL_BYTES = 128 * 1024
const HEAD_PROBE_BYTES = 8192
const MAX_REVIEW_FILES = 200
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

function parseTopicMapMarkdown(text) {
  const topics = []
  const topicByPath = new Map()
  let domain = ''
  let current = null

  const flush = () => {
    if (current && current.pages.length) {
      topics.push({
        name: current.name,
        domain: current.domain,
        count: current.declaredCount || current.pages.length,
        pages: current.pages,
      })
    }
    current = null
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const h2 = /^##\s+(.+)$/.exec(line)
    if (h2) {
      flush()
      const clean = h2[1].replace(/[（(]\s*\d+\s*页\s*[)）]\s*$/, '').trim()
      domain = clean
      current = { name: clean, domain: clean, declaredCount: 0, pages: [], fromH2: true }
      continue
    }
    const h3 = /^###\s+(.+)$/.exec(line)
    if (h3) {
      if (current && !current.fromH2) flush()
      else if (current && current.pages.length) flush()
      const rawTitle = h3[1].trim()
      const countMatch = /[（(]\s*(\d+)\s*页\s*[)）]\s*$/.exec(rawTitle)
      const name = rawTitle.replace(/[（(]\s*\d+\s*页\s*[)）]\s*$/, '').trim()
      current = { name, domain: domain || name, declaredCount: countMatch ? Number.parseInt(countMatch[1], 10) : 0, pages: [], fromH2: false }
      continue
    }
    if (current && /^[-*]\s+\[\[/.test(line)) {
      const links = extractWikilinks(line)
      if (!links.length) continue
      const link = links[0]
      if (!current.pages.some(p => p.path === link.path)) current.pages.push(link)
      if (!topicByPath.has(link.path)) topicByPath.set(link.path, current.name)
    }
  }
  flush()
  return { topics, topicByPath }
}

function parseIndexMarkdown(text) {
  const updatedMatch = /最后更新[：:]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(text)
    ?? /Last updated[：:]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i.exec(text)
  const pageCountMatch = /页面总数[：:]\s*([\d,]+)/.exec(text)
    ?? /Total pages[：:]\s*([\d,]+)/i.exec(text)
  const rawCountMatch = /`raw\/`[^。\n]*?([\d,]+)\s*份/.exec(text)
    ?? /([\d,]+)\s*份\s*Raw/i.exec(text)
  const parseNum = raw => (raw ? Number.parseInt(String(raw).replaceAll(',', ''), 10) : null)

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
      if (cells.length >= 2 && !/^[-:\s]+$/.test(cells[0]) && !/^(领域|主题|Domain|Topic)$/i.test(cells[0])) {
        // 兼容 3 列（主题 | 阅读路径 | 页数）和 4 列（领域 | 主题 | 核心入口 | 页数）
        const isFourCol = cells.length >= 4
        const domain = isFourCol ? cells[0] : ''
        const topicName = isFourCol ? cells[1] : cells[0]
        const linksCell = isFourCol ? cells[2] : cells[1]
        const countCell = isFourCol ? cells[3] : cells[2]
        const links = extractWikilinks(linksCell)
        const count = parseNum(countCell) || links.length
        if (topicName && links.length) {
          topics.push({ name: topicName, ...(domain ? { domain } : {}), count, pages: links })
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
    pageCount: parseNum(pageCountMatch?.[1]) ?? pages.length,
    rawCount: parseNum(rawCountMatch?.[1]),
    topics,
    pages,
  }
}

async function readHeadUtf8(filePath, maxBytes = HEAD_PROBE_BYTES) {
  let handle
  try {
    handle = await open(filePath, 'r')
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    await handle?.close()
  }
}

async function enrichPagesSignals(root, pages) {
  let contestedCount = 0
  let highConfidenceCount = 0
  let cursor = 0
  const processPage = async page => {
    const head = await readHeadUtf8(join(root, page.path))
    if (!head) return
    const { metadata } = decodeFrontmatter(head)
    const confidence = typeof metadata.confidence === 'string' ? metadata.confidence.trim().toLowerCase() : ''
    const contested = metadata.contested === true
    if (confidence) page.confidence = confidence
    if (contested) {
      page.contested = true
      contestedCount += 1
    }
    if (confidence === 'high') highConfidenceCount += 1
  }
  const workers = Array.from({ length: Math.min(24, pages.length) }, async () => {
    while (cursor < pages.length) await processPage(pages[cursor++])
  })
  await Promise.all(workers)
  return { contestedCount, highConfidenceCount }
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
      return { wikiRoot, available: false, updated: null, pageCount: 0, rawCount: null, contestedCount: 0, highConfidenceCount: 0, topics: [], pages: [], recent: [] }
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
  // 优先使用 _meta/topic-map.md 的完整领域/子专题映射覆盖粗粒度表格
  try {
    const topicMapText = await readFile(join(root, '_meta', 'topic-map.md'), 'utf8')
    const mapped = parseTopicMapMarkdown(topicMapText)
    if (mapped.topics.length) {
      parsed.topics = mapped.topics
      for (const page of parsed.pages) {
        const mappedTopic = mapped.topicByPath.get(page.path)
        if (mappedTopic) page.topic = mappedTopic
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const signals = await enrichPagesSignals(root, parsed.pages)
  const requestedRecent = Number(recentLimit)
  const limit = Number.isFinite(requestedRecent) ? Math.max(0, Math.min(30, requestedRecent)) : 0
  const recent = limit > 0 ? await parseRecentLog(root, limit) : []
  return { wikiRoot: root, available: true, ...parsed, ...signals, recent }
}

/**
 * Dynamically discover writing skills under `<wikiRoot>/.agents/skills/` so Media Desk
 * can offer them inside the unified style control without hardcoding skill definitions.
 * @param {string} wikiRoot
 * @returns {Promise<Array<{id: string, skillName: string, name: string, description: string, skillPath: string, checkerScript: string|null, checklistPath: string|null}>>}
 */
export async function readWikiWritingSkills(wikiRoot) {
  if (typeof wikiRoot !== 'string' || !wikiRoot.trim()) return []
  let root
  try { root = await realpath(wikiRoot) } catch { return [] }
  const skillsDir = join(root, '.agents', 'skills')
  let entries = []
  try { entries = await readdir(skillsDir, { withFileTypes: true }) } catch { return [] }

  const skills = []
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const slug = entry.name.trim()
    if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug) || NON_WRITING_SKILLS.has(slug)) continue
    const skillRel = `.agents/skills/${slug}/SKILL.md`
    let text
    try { text = await readFile(join(root, skillRel), 'utf8') } catch { continue }
    const { metadata, body } = decodeFrontmatter(text)
    const skillName = typeof metadata.name === 'string' && metadata.name.trim() ? metadata.name.trim() : slug
    const normalizedSlug = skillName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
    const idSlug = /^[a-z0-9][a-z0-9-]*$/.test(normalizedSlug) ? normalizedSlug : slug
    const description = typeof metadata.description === 'string' ? metadata.description.trim() : ''
    const title = headingTitle(body, skillName)
    let checkerScript = null
    let checklistPath = null
    try {
      const checkRel = `.agents/skills/${slug}/scripts/check_prose.py`
      if ((await stat(join(root, checkRel))).isFile()) checkerScript = checkRel
    } catch {}
    try {
      const listRel = `.agents/skills/${slug}/references/quality-check.md`
      if ((await stat(join(root, listRel))).isFile()) checklistPath = listRel
    } catch {}
    skills.push({
      id: `skill:${idSlug}`,
      skillName,
      name: skillName,
      title,
      description,
      skillPath: skillRel,
      checkerScript,
      checklistPath,
    })
  }
  skills.sort((a, b) => {
    const ia = WRITING_SKILL_ORDER.indexOf(a.skillName)
    const ib = WRITING_SKILL_ORDER.indexOf(b.skillName)
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
    return a.skillName.localeCompare(b.skillName)
  })
  return skills
}

/**
 * Resolve a persisted `skill:*` style identifier against discovered Wiki writing skills,
 * accepting both normalized slug IDs and legacy `skill:<skillName>` values.
 * @param {object[]} skills - Writing skills returned by `readWikiWritingSkills`.
 * @param {string|null|undefined} styleId - Persisted `activeStyleId` or per-work `styleId`.
 * @returns {object|null} The matching skill descriptor, or null when absent.
 */
export function findWikiWritingSkill(skills, styleId) {
  if (!Array.isArray(skills) || typeof styleId !== 'string' || !styleId.startsWith('skill:')) return null
  const exact = skills.find(row => row?.id === styleId)
  if (exact) return exact
  const raw = styleId.slice('skill:'.length)
  return skills.find(row => row?.skillName === raw || row?.name === raw) ?? null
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

function escapeWikilinkLabel(label) {
  return String(label || '').replace(/[\[\]|]/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Derive Obsidian-compatible `[[path|Title]]` links from work `sources[]`.
 * @param {object[]} sources
 * @returns {string[]}
 */
export function deriveWikiLinks(sources) {
  if (!Array.isArray(sources)) return []
  const seen = new Set()
  const links = []
  for (const row of sources) {
    if (!row || typeof row.reference !== 'string') continue
    const rel = normalizeRelPath(row.reference)
    if (!isAllowedWikiPath(rel)) continue
    const target = rel.slice(0, -3)
    if (seen.has(target)) continue
    seen.add(target)
    const label = escapeWikilinkLabel(row.title || row.label || '')
    links.push(label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`)
  }
  return links
}

function encodeRelativeMdPath(relFromNotes) {
  const clean = String(relFromNotes || '').replaceAll('\\', '/').replace(/^\/+/, '')
  return `<../${clean}>`
}

function escapeMarkdownLinkUrl(url) {
  return String(url).replace(/[\r\n]+/g, '').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s+/g, '%20')
}

/**
 * Idempotently embed or refresh accepted visuals and Wiki backlinks inside a work Markdown body.
 * User-written prose outside the managed markers is preserved untouched.
 * @param {string} body
 * @param {{sources?: object[], media?: Array<{label: string, relativePath: string}>}} options
 * @returns {{body: string, mediaCount: number, wikiLinkCount: number}}
 */
export function composeWikiArtifactBody(body, { sources = [], media = [] } = {}) {
  const validMedia = media.filter(row => row && typeof row.relativePath === 'string' && row.relativePath.trim())
  const wikiSources = (Array.isArray(sources) ? sources : []).filter(row => row && typeof row.reference === 'string' && isAllowedWikiPath(normalizeRelPath(row.reference)))

  const blocks = []
  if (validMedia.length) {
    blocks.push('## 视觉素材')
    blocks.push('')
    for (const asset of validMedia) {
      const alt = String(asset.label || '配图').replace(/[\[\]]/g, '').trim() || '配图'
      blocks.push(`![${alt}](${encodeRelativeMdPath(asset.relativePath)})`)
    }
  }
  if (wikiSources.length) {
    if (blocks.length) blocks.push('')
    blocks.push('## 参考与 Wiki 关联')
    blocks.push('')
    const seen = new Set()
    for (const row of wikiSources) {
      const rel = normalizeRelPath(row.reference)
      if (seen.has(rel)) continue
      seen.add(rel)
      const target = rel.slice(0, -3)
      const label = escapeWikilinkLabel(row.title || row.label || basename(target))
      const wikilink = label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`
      const details = [row.date, row.limitations].filter(Boolean).join(' · ')
      const external = typeof row.url === 'string' && /^https?:\/\//.test(row.url) ? ` · [原链接](${escapeMarkdownLinkUrl(row.url)})` : ''
      blocks.push(`- ${wikilink}${details ? ` — ${details}` : ''}${external}`)
    }
  }

  const raw = String(body ?? '')
  const startIdx = raw.indexOf(BUNDLE_START)
  const endIdx = startIdx >= 0 ? raw.indexOf(BUNDLE_END, startIdx + BUNDLE_START.length) : -1
  if (!blocks.length) {
    if (startIdx >= 0 && endIdx > startIdx) {
      const before = raw.slice(0, startIdx).replace(/(?:^|(?:\r?\n){2})---(?:\r?\n){1,2}$/, '').trimEnd()
      const after = raw.slice(endIdx + BUNDLE_END.length).trimStart()
      const cleaned = [before, after].filter(Boolean).join('\n\n').trim()
      return { body: cleaned, mediaCount: 0, wikiLinkCount: 0 }
    }
    return { body: raw, mediaCount: 0, wikiLinkCount: 0 }
  }

  const section = [BUNDLE_START, ...blocks, BUNDLE_END].join('\n')
  let next
  if (startIdx >= 0 && endIdx > startIdx) {
    next = raw.slice(0, startIdx) + section + raw.slice(endIdx + BUNDLE_END.length)
  } else {
    const trimmed = raw.trimEnd()
    next = trimmed ? `${trimmed}\n\n---\n\n${section}\n` : `${section}\n`
  }
  return {
    body: next,
    mediaCount: validMedia.length,
    wikiLinkCount: deriveWikiLinks(wikiSources).length,
  }
}

function slugifyTitle(title, fallbackId) {
  const raw = String(title || '').trim()
  const hasCjk = /[一-鿿]/.test(raw)
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (ascii.length >= 3 && (!hasCjk || ascii.includes('-'))) return ascii
  const suffix = String(fallbackId || 'post').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(-8) || 'post'
  return `post-${suffix}`
}

function summarizeBody(body) {
  const stripped = stripManagedBundle(body)
    .replace(/^#+\s+.*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>]/g, '')
    .split(/\r?\n\s*\r?\n/)
    .map(p => p.replace(/\s+/g, ' ').trim())
    .find(p => p.length >= 12) ?? ''
  return stripped.length > 140 ? `${stripped.slice(0, 139)}…` : stripped
}

/**
 * Build a candidate entry for `sites/personal-blog/publications.json` from a registered work.
 * @param {object} work
 * @param {Record<string, {relativePath?: string}>} [mediaReferences]
 * @returns {{entry: object, json: string, warnings: string[]}}
 */
export function buildBlogPublicationEntry(work, mediaReferences = {}) {
  if (!work?.content?.relativePath) {
    throw Object.assign(new Error('Work has no registered Notes file yet'), { status: 409 })
  }
  const source = `notes/${work.content.relativePath.replaceAll('\\', '/').replace(/^\/+/, '')}`
  const cover = work.production?.cover
  const coverId = cover?.media?.id ?? cover?.mediaId
  const coverRel = (coverId && mediaReferences?.[coverId]?.relativePath) || cover?.media?.relativePath || null
  const tags = Array.isArray(work.tags) && work.tags.length ? work.tags.slice(0, 6) : ['随笔']
  const description = summarizeBody(work.body) || String(work.title || '').trim()
  const entry = {
    source,
    slug: slugifyTitle(work.title, work.id),
    ...(coverRel ? { cover: `notes/${coverRel.replaceAll('\\', '/').replace(/^\/+/, '')}` } : {}),
    tags,
    description,
  }
  const warnings = []
  const rawBody = String(work.body ?? '')
  const nonSpaceLen = stripManagedBundle(rawBody).replace(/\s+/g, '').length
  if (nonSpaceLen < 200) warnings.push('正文不足 200 个非空白字符，博客同步器会拒绝导出')
  if (!['ready', 'published'].includes(work.status)) warnings.push(`当前作品状态为「${work.status}」，建议审阅定稿后再加入博客选稿清单`)
  if (!/^[a-z0-9-]+$/.test(entry.slug) || entry.slug.startsWith('post-')) warnings.push('已生成临时英文 slug，建议替换为更具可读性的稳定英文 slug')
  if (typeof work.id === 'string' && work.id.startsWith('seed_')) warnings.push('当前作品仍是示例数据，请复制为自己的作品后再发布')
  if (/\[\[[^\]]+\]\]/.test(rawBody)) warnings.push('正文包含 Obsidian [[wikilinks]]，博客同步前请转换为标准 Markdown 链接')
  const registeredMedia = new Set(Object.values(mediaReferences ?? {}).map(row => String(row?.relativePath ?? '').replaceAll('\\', '/').replace(/^\/+/, '')))
  const inlineImages = [...rawBody.matchAll(/!\[[^\]]*\]\((?:<([^>]+)>|([^)\s]+))[^)]*\)/g)]
  if (inlineImages.some(match => {
    const src = (match[1] ?? match[2] ?? '').replaceAll('\\', '/').replace(/^\.\.\//, '')
    return !registeredMedia.has(src.replace(/^notes\//, ''))
  })) warnings.push('正文包含未登记指纹的内联图片，博客同步前请改用媒体资源')
  return { entry, json: JSON.stringify(entry, null, 2), warnings }
}

function summarizeMarkdownExcerpt(body, maxLen = 160) {
  const plain = stripManagedBundle(body)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/[`>*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= maxLen) return plain
  return `${plain.slice(0, maxLen).trimEnd()}…`
}

function reviewPath(value) {
  return typeof value === 'string' ? value.trim().replaceAll('\\', '/').replace(/^\.\//, '') : ''
}

async function reviewDirectory(wikiRoot) {
  const directory = join(await realpath(wikiRoot), 'notes', 'reviews')
  if (await realpath(directory) !== directory) throw Object.assign(new Error(tr('复盘目录必须位于绑定的 Wiki 内')), { status: 400 })
  return directory
}

/**
 * @param {string} wikiRoot - Bound Wiki directory.
 * @returns {Promise<string|null>} Directory and report file stamp for detecting additions, removals and in-place rewrites.
 */
export async function reviewDirectoryStamp(wikiRoot) {
  try {
    const directory = await reviewDirectory(wikiRoot)
    const dirInfo = await stat(directory)
    const entries = (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    if (entries.length > MAX_REVIEW_FILES) entries.sort((a, b) => b.name.localeCompare(a.name))
    let maxMtime = 0
    let totalSize = 0
    const stats = await Promise.all(entries.slice(0, MAX_REVIEW_FILES).map(entry => lstat(join(directory, entry.name)).catch(() => null)))
    for (const info of stats) {
      if (!info || !info.isFile()) continue
      if (info.mtimeMs > maxMtime) maxMtime = info.mtimeMs
      totalSize += info.size
    }
    return `${dirInfo.mtimeMs}:${entries.length}:${maxMtime}:${totalSize}`
  } catch (error) {
    // Only the archive request should surface an unreadable directory. Other workbench views remain available.
    if (error.code || error.status) return null
    throw error
  }
}

async function readReview(directory, name, headOnly = false) {
  const path = join(directory, name)
  const entry = await lstat(path)
  const invalid = () => Object.assign(new Error(tr('复盘文件不可用或体积过大')), { status: 400 })
  if (!entry.isFile() || entry.size > MAX_SOURCE_BYTES) throw invalid()
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.ino !== entry.ino || info.dev !== entry.dev || info.size > MAX_SOURCE_BYTES) throw invalid()
    const size = headOnly ? Math.min(info.size, HEAD_PROBE_BYTES) : info.size
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset)
      if (!bytesRead) throw invalid()
      offset += bytesRead
    }
    const text = buffer.toString('utf8')
    const { metadata, body } = decodeFrontmatter(text)
    const title = typeof metadata.title === 'string' && metadata.title.trim() || headingTitle(body, basename(name, '.md'))
    return { title, body, text, updatedAt: info.mtime.toISOString() }
  } finally {
    await handle.close()
  }
}

/**
 * @param {string} wikiRoot - Bound Wiki directory.
 * @param {string} relativePath - Markdown report directly under notes/reviews/.
 * @param {number} [maxChars=24000] - Preview character limit.
 * @returns {Promise<object>} Canonical relative path, title, preview and truncation flag. Missing reports return HTTP 404.
 */
export async function readWikiReviewFile(wikiRoot, relativePath, maxChars = 24000) {
  const path = reviewPath(relativePath)
  const match = /^notes\/reviews\/([^/\0]+\.md)$/.exec(path)
  if (!match) throw Object.assign(new Error(tr('请选择 notes/reviews/ 下的复盘文档')), { status: 400 })
  try {
    const { title, text, updatedAt } = await readReview(await reviewDirectory(wikiRoot), match[1])
    return { path, title, updatedAt, text: text.slice(0, maxChars), truncated: text.length > maxChars }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw Object.assign(new Error(tr('复盘文件不存在，请刷新档案')), { status: 404 })
    throw error
  }
}

/**
 * @param {string} wikiRoot - Bound Wiki directory.
 * @param {object[]} items - Registered works and their Wiki sources.
 * @returns {Promise<object>} Bounded archive excerpts and topic coverage, independent of publishing metrics.
 */
export async function readWikiReviewsAndCoverage(wikiRoot, items = []) {
  const root = resolve(wikiRoot)
  const realWorks = items.filter(item => item && !item.sample && !item.parentId)
  const reviewByPath = new Map(realWorks.filter(work => work.reviewPath).map(work => [reviewPath(work.reviewPath), work]))
  const workById = new Map(realWorks.map(work => [work.id, work]))
  const reviews = []
  let directory, entries = []
  try {
    directory = await reviewDirectory(root)
    entries = (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith('.md'))
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error
  }
  const reviewsTruncated = entries.length > MAX_REVIEW_FILES
  if (reviewsTruncated) entries.sort((a, b) => b.name.localeCompare(a.name))
  for (const entry of entries.slice(0, MAX_REVIEW_FILES)) {
    const path = 'notes/reviews/' + entry.name
    try {
      const { title, body, updatedAt } = await readReview(directory, entry.name, true)
      const linked = reviewByPath.get(path) ?? workById.get(entry.name.slice(0, -3))
      reviews.push({ path, title, updatedAt, excerpt: summarizeMarkdownExcerpt(body), workId: linked?.id ?? null, workTitle: linked?.title ?? null })
    } catch (error) {
      // A removed, invalid or unreadable report must not hide the remaining archive.
      if (!error.status && !error.code) throw error
    }
  }
  reviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const overview = await readWikiOverview(root, { recentLimit: 0 })
  const worksByPage = new Map()
  for (const work of realWorks) {
    const refs = new Set()
    for (const source of work.noteMetadata?.sources ?? []) {
      if (typeof source?.reference !== 'string') continue
      const rel = normalizeRelPath(source.reference)
      if (rel) refs.add(rel)
    }
    for (const ref of refs) {
      const list = worksByPage.get(ref) ?? []
      list.push({ id: work.id, title: work.title, status: work.status, styleId: work.styleId ?? null })
      worksByPage.set(ref, list)
    }
  }

  const pageMap = new Map(overview.pages.map(page => [page.path, page]))
  const coveredPagePaths = new Set()
  const topics = overview.topics.map(topic => {
    const topicPages = []
    const seenTopicPages = new Set()
    for (const link of topic.pages ?? []) {
      const path = typeof link === 'string' ? link : link?.path
      if (!path || seenTopicPages.has(path)) continue
      seenTopicPages.add(path)
      topicPages.push(pageMap.get(path) ?? { path, title: link?.label || basename(path, '.md'), topic: topic.name })
    }
    for (const page of overview.pages) {
      if (!seenTopicPages.has(page.path) && page.topic === topic.name) {
        seenTopicPages.add(page.path)
        topicPages.push(page)
      }
    }
    let coveredPageCount = 0
    let contestedCount = 0
    const workMap = new Map()
    for (const page of topicPages) {
      if (page.contested) contestedCount += 1
      const matched = worksByPage.get(page.path)
      if (matched?.length) {
        coveredPageCount += 1
        if (pageMap.has(page.path)) coveredPagePaths.add(page.path)
        for (const work of matched) workMap.set(work.id, work)
      }
    }
    return {
      name: topic.name,
      domain: topic.domain || '',
      pageCount: topicPages.length || topic.count || 0,
      contestedCount,
      coveredPageCount,
      workCount: workMap.size,
      works: [...workMap.values()],
    }
  })

  // Count covered pages even if they do not have a topic assignment
  for (const ref of worksByPage.keys()) {
    if (pageMap.has(ref)) coveredPagePaths.add(ref)
  }

  const contestedPages = overview.pages.filter(page => page.contested)
  const uncoveredContested = contestedPages
    .filter(page => !worksByPage.has(page.path))
    .map(page => ({ path: page.path, title: page.title, topic: page.topic || '', summary: page.summary || '' }))

  return {
    reviews, reviewsTruncated,
    topics,
    uncoveredContested,
    summary: {
      totalTopics: topics.length,
      coveredTopics: topics.filter(topic => topic.workCount > 0).length,
      totalPages: overview.pages.length,
      coveredPages: coveredPagePaths.size,
      totalContested: contestedPages.length,
      coveredContested: contestedPages.length - uncoveredContested.length,
      reviewCount: reviews.length,
    },
  }
}
