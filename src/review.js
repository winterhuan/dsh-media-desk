/** Review calculations shared by the workbench and Host. */
export const METRIC_COUNTS = ['views', 'likes', 'comments', 'shares', 'saves']

/** @param {object} row - Feedback entry. @returns {boolean} Whether it contributes to the charts. */
export function hasMetricCounts(row) {
  return METRIC_COUNTS.some(key => row[key] > 0)
}

export const BUNDLE_START = '<!-- media-desk:wiki-bundle:start -->'
export const BUNDLE_END = '<!-- media-desk:wiki-bundle:end -->'
const managedSection = new RegExp('(?:\\r?\\n\\r?\\n---\\r?\\n\\r?\\n)?' + BUNDLE_START + '[\\s\\S]*?' + BUNDLE_END, 'g')

/** @param {string} body - Work Markdown. @returns {string} Text outside generated media and links. */
export function stripManagedBundle(body) {
  const text = String(body ?? '')
  if (!text.includes(BUNDLE_START)) return text
  return text.replace(managedSection, '')
}

/**
 * @param {object} item - Work hydrated with its fixed AI original.
 * @returns {boolean} Whether the saved prose differs from that original, excluding frontmatter and managed blocks.
 */
export function hasManuscriptEdits(item) {
  if (!item || typeof item.body !== 'string') return false
  const prose = body => stripManagedBundle(body).replaceAll('\r\n', '\n').trimEnd()
  const currentBody = prose(item.body)
  const drafts = Object.values(item.drafts ?? {}).filter(Boolean)
  const currentDraft = drafts.find(row => row.current && (typeof row.aiText === 'string' || row.aiVersion))
  if (currentDraft) {
    if (typeof currentDraft.aiText === 'string') return prose(currentDraft.aiText) !== currentBody
    if (currentDraft.aiVersion?.sha256 && item.content?.sha256) return currentDraft.aiVersion.sha256 !== item.content.sha256
    return false
  }
  const original = item.production?.aiArticle
  if (typeof original === 'string') return prose(original) !== currentBody
  if (item.production?.aiVersion?.sha256 && item.content?.sha256) return item.production.aiVersion.sha256 !== item.content.sha256
  const draft = drafts.find(row => typeof row.aiText === 'string' || row.aiVersion)
  if (!draft) return false
  if (typeof draft.aiText === 'string') return prose(draft.aiText) !== currentBody
  if (draft.aiVersion?.sha256 && item.content?.sha256) return draft.aiVersion.sha256 !== item.content.sha256
  return false
}
