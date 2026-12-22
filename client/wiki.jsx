// 从绑定 Wiki 浏览主题、知识页与近期摄取动态，创建选题或关联来源到作品。
import React from 'react'
import { attachWikiToWork, createWorkFromWiki, fetchWikiOverview, previewWikiPage, promoteWorkToWiki, setDesk, toast, useDesk } from './desk.js'
import { t } from './i18n.js'
import { Dialog, Icon, Segmented } from './ui.jsx'

const TYPE_LABEL = {
  entity: '实体',
  concept: '概念',
  comparison: '比较',
  query: '查询',
  raw: '原始来源',
}

function normalizeQuery(text) {
  return String(text || '').trim().toLowerCase()
}

function matchesPage(page, q) {
  if (!q) return true
  const hay = `${page.title} ${page.path} ${page.topic} ${page.summary}`.toLowerCase()
  return q.split(/\s+/).filter(Boolean).every(part => hay.includes(part))
}

/** @returns {React.ReactElement|null} Wiki topic/page picker for creating a work or attaching sources. */
export function WikiPickerDialog() {
  const picker = useDesk(s => s.wikiPicker)
  const items = useDesk(s => s.state?.items ?? [])
  const [tab, setTab] = React.useState('pages')
  const [overview, setOverview] = React.useState(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [query, setQuery] = React.useState('')
  const [topic, setTopic] = React.useState('all')
  const [signalFilter, setSignalFilter] = React.useState('all')
  const [selected, setSelected] = React.useState([])
  const [title, setTitle] = React.useState('')
  const [note, setNote] = React.useState('')
  const [preview, setPreview] = React.useState(null)
  const [previewBusy, setPreviewBusy] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)

  const targetWork = picker?.mode === 'attach' ? items.find(row => row.id === picker.workId) : null
  const attachedRefs = React.useMemo(() => new Set(
    (targetWork?.noteMetadata?.sources ?? []).map(row => row?.reference).filter(Boolean),
  ), [targetWork])

  const load = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchWikiOverview(16)
      setOverview(data)
    } catch (cause) {
      setError(cause.message || String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    if (!picker) return
    setTab(picker.tab ?? 'pages')
    setQuery(picker.initialQuery ?? '')
    setTopic(picker.initialTopic ?? 'all')
    setSignalFilter(picker.initialSignal ?? 'all')
    setSelected(Array.isArray(picker.initialPaths) ? [...picker.initialPaths] : [])
    setTitle(picker.initialTitle ?? '')
    setNote(picker.initialBody ?? '')
    setPreview(null)
    setError(null)
    load()
  }, [picker, load])

  if (!picker) return null

  const close = () => setDesk({ wikiPicker: null })
  const togglePath = (path) => {
    if (picker.mode === 'attach' && attachedRefs.has(path)) return
    if (!selected.includes(path) && selected.length >= 12) {
      toast(t('最多选择 12 个 Wiki 来源'), { error: true })
      return
    }
    setSelected(prev => prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path])
  }
  const addRefs = (refs) => {
    const clean = refs.filter(ref => !(picker.mode === 'attach' && attachedRefs.has(ref)))
    setSelected(prev => {
      const next = [...new Set([...prev, ...clean])]
      if (next.length > 12) toast(t('最多选择 12 个 Wiki 来源'), { error: true })
      return next.slice(0, 12)
    })
  }

  const openPreview = async (path) => {
    setPreviewBusy(true)
    setError(null)
    try {
      setPreview(await previewWikiPage(path))
    } catch (cause) {
      setError(cause.message || String(cause))
    } finally {
      setPreviewBusy(false)
    }
  }

  const submit = async () => {
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      if (picker.mode === 'attach') {
        if (!selected.length) return
        const ok = await attachWikiToWork(picker.workId, selected)
        if (ok) close()
      } else {
        const cleanTitle = title.trim()
        if (!selected.length && !cleanTitle) return
        const id = await createWorkFromWiki({ title: cleanTitle, body: note.trim(), paths: selected })
        if (id) close()
      }
    } finally {
      setSubmitting(false)
    }
  }

  const startFromRecent = (entry) => {
    if (picker.mode === 'attach') {
      if (entry.refs.length) addRefs(entry.refs)
      return
    }
    setTitle(entry.subject)
    if (entry.summary && !note.trim()) setNote(entry.summary)
    if (entry.refs.length) addRefs(entry.refs)
    setTab('pages')
  }

  const q = normalizeQuery(query)
  const pages = overview?.pages ?? []
  const uncovered = signalFilter === 'contested' && picker.uncoveredPaths ? new Set(picker.uncoveredPaths) : null
  const filteredPages = pages.filter(page =>
    (!uncovered || uncovered.has(page.path))
    && (topic === 'all' || page.topic === topic)
    && (signalFilter === 'all' || (signalFilter === 'contested' ? page.contested === true : page.confidence === 'high'))
    && matchesPage(page, q))
  const recent = overview?.recent ?? []
  const filteredRecent = q
    ? recent.filter(entry => `${entry.subject} ${entry.summary} ${entry.refs.join(' ')}`.toLowerCase().includes(q))
    : recent

  const isAttach = picker.mode === 'attach'
  const dialogTitle = isAttach ? t('关联 Wiki 页面') : t('从 Wiki 选题')

  return (
    <Dialog title={dialogTitle} onClose={close} width={760}>
      <div className="md-wiki-picker" aria-busy={loading || submitting}>
        <div className="md-wiki-bar">
          <Segmented
            label={t('Wiki 视图')}
            value={tab}
            onChange={setTab}
            options={[
              { value: 'pages', label: t('知识页与主题') },
              { value: 'recent', label: t('近期摄取动态') },
            ]}
          />
          <div className="md-wiki-search">
            <Icon name="search" size={14} />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t('搜索标题、路径、主题或摘要')}
              aria-label={t('搜索 Wiki')}
            />
          </div>
          <button type="button" className="md-btn is-small" onClick={load} disabled={loading}>
            <Icon name="refresh" size={13} />{t('刷新')}
          </button>
        </div>

        {overview?.available === false ? (
          <p className="md-muted md-wiki-empty">{t('未找到绑定的 Wiki 目录：{path}', { path: overview.wikiRoot || '' })}</p>
        ) : null}

        {overview?.available ? (
          <div className="md-wiki-meta-row">
            <p className="md-wiki-meta">
              <span>{t('共 {n} 个知识页', { n: overview.pageCount ?? pages.length })}</span>
              {overview.rawCount ? <span> · {t('{n} 份原始来源', { n: overview.rawCount })}</span> : null}
              {overview.updated ? <span> · {t('索引更新于 {date}', { date: overview.updated })}</span> : null}
            </p>
            {tab === 'pages' && (overview.contestedCount || overview.highConfidenceCount) ? (
              <div className="md-wiki-signals">
                {overview.contestedCount ? (
                  <button type="button" className={`md-wiki-chip ${signalFilter === 'contested' ? 'is-on' : ''}`} onClick={() => setSignalFilter(v => v === 'contested' ? 'all' : 'contested')}>
                    {t(picker.uncoveredPaths ? '未挖争议选题 ({n})' : '有争议 ({n})', { n: picker.uncoveredPaths?.length ?? overview.contestedCount })}
                  </button>
                ) : null}
                {overview.highConfidenceCount ? (
                  <button type="button" className={`md-wiki-chip ${signalFilter === 'high' ? 'is-on' : ''}`} onClick={() => setSignalFilter(v => v === 'high' ? 'all' : 'high')}>
                    {t('高置信 ({n})', { n: overview.highConfidenceCount })}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? <p className="md-wiki-error" role="alert">{error}</p> : null}

        {tab === 'pages' && overview?.available ? (
          <>
            {overview.topics?.length ? (
              <div className="md-wiki-topics" role="list" aria-label={t('Wiki 主题')}>
                <button type="button" className={`md-wiki-chip ${topic === 'all' ? 'is-on' : ''}`} onClick={() => setTopic('all')}>
                  {t('全部')} ({pages.length})
                </button>
                {overview.topics.map(entry => (
                  <button
                    type="button"
                    key={entry.name}
                    className={`md-wiki-chip ${topic === entry.name ? 'is-on' : ''}`}
                    onClick={() => setTopic(entry.name)}
                  >
                    {entry.name} ({entry.count})
                  </button>
                ))}
              </div>
            ) : null}

            <div className="md-wiki-list" role="list">
              {filteredPages.length === 0 ? (
                <p className="md-muted md-wiki-empty">{loading ? t('正在读取 Wiki 索引…') : t('没有匹配的 Wiki 页面')}</p>
              ) : filteredPages.slice(0, 80).map(page => {
                const picked = selected.includes(page.path)
                const already = isAttach && attachedRefs.has(page.path)
                return (
                  <div key={page.path} className={`md-wiki-row ${picked ? 'is-picked' : ''}`} role="listitem">
                    <label className="md-wiki-check">
                      <input
                        type="checkbox"
                        checked={picked || already}
                        disabled={already}
                        onChange={() => togglePath(page.path)}
                      />
                      <span className="md-wiki-row-body">
                        <span className="md-wiki-row-head">
                          <strong>{page.title}</strong>
                          <span className="md-wiki-badge">{t(TYPE_LABEL[page.type] ?? page.type)}</span>
                          {page.topic ? <span className="md-wiki-badge is-topic">{page.topic}</span> : null}
                          {page.contested ? <span className="md-wiki-badge is-contested">{t('争议')}</span> : null}
                          {page.confidence === 'high' ? <span className="md-wiki-badge is-high">{t('高置信')}</span> : null}
                          {already ? <span className="md-wiki-badge is-linked">{t('已关联')}</span> : null}
                        </span>
                        {page.summary ? <span className="md-wiki-row-summary">{page.summary}</span> : null}
                        <span className="md-wiki-row-path">{page.path}</span>
                      </span>
                    </label>
                    <button
                      type="button"
                      className="md-link-btn md-nowrap"
                      disabled={previewBusy}
                      onClick={() => openPreview(page.path)}
                    >
                      {t('预览')}
                    </button>
                  </div>
                )
              })}
            </div>
            {filteredPages.length > 80 ? (
              <p className="md-muted md-wiki-limit">{t('仅显示前 80 个匹配页面，共 {n} 个；请用搜索缩小范围', { n: filteredPages.length })}</p>
            ) : null}
          </>
        ) : null}

        {tab === 'recent' && overview?.available ? (
          <div className="md-wiki-list" role="list">
            {filteredRecent.length === 0 ? (
              <p className="md-muted md-wiki-empty">{loading ? t('正在读取 Wiki 日志…') : t('暂无近期摄取记录')}</p>
            ) : filteredRecent.map((entry, idx) => (
              <div key={`${entry.date}-${idx}`} className="md-wiki-recent" role="listitem">
                <div className="md-wiki-recent-head">
                  <span className="md-wiki-badge">{entry.action}</span>
                  <span className="md-wiki-date">{entry.date}</span>
                  <strong>{entry.subject}</strong>
                  {isAttach && entry.refs.length && entry.refs.every(ref => attachedRefs.has(ref)) ? <span className="md-wiki-badge is-linked">{t('已关联')}</span> : null}
                  <span style={{ flex: 1 }} />
                  <button type="button" className="md-btn is-small" onClick={() => startFromRecent(entry)}>
                    {isAttach ? t('选中关联页') : t('以此起题')}
                  </button>
                </div>
                {entry.summary ? <p className="md-wiki-row-summary">{entry.summary}</p> : null}
                {entry.refs.length ? (
                  <div className="md-wiki-refs">
                    {entry.refs.map(ref => {
                      const already = isAttach && attachedRefs.has(ref)
                      const picked = selected.includes(ref) || already
                      return (
                        <button
                          type="button"
                          key={ref}
                          className={`md-wiki-chip ${picked ? 'is-on' : ''} ${already ? 'is-linked' : ''}`}
                          disabled={already}
                          title={already ? t('已关联') : undefined}
                          onClick={() => togglePath(ref)}
                        >
                          {picked ? '✓ ' : '+ '}{ref}{already ? ` · ${t('已关联')}` : ''}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {preview ? (
          <details className="md-wiki-preview" open>
            <summary>
              <span>{preview.title} · {preview.path}</span>
              <button type="button" className="md-link-btn" onClick={() => setPreview(null)}>{t('收起预览')}</button>
            </summary>
            <textarea readOnly rows={8} value={preview.text} aria-label={t('Wiki 页面预览')} />
          </details>
        ) : null}

        <div className="md-wiki-foot">
          {!isAttach ? (
            <div className="md-wiki-create-fields">
              <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t('选题标题（留空则沿用首个选中页面标题）')}
                aria-label={t('选题标题')}
              />
              <textarea
                rows={2}
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder={t('创作角度、目标读者或想讲清的核心问题（可选）')}
                aria-label={t('创作角度')}
              />
            </div>
          ) : null}
          <div className="md-wiki-actions">
            <span className="md-muted">
              {t('已选 {n} 个 Wiki 来源', { n: selected.length })}
              {selected.length >= 12 ? <span className="md-wiki-limit"> · {t('已达 12 个来源上限')}</span> : null}
              {selected.length ? (
                <> · <button type="button" className="md-link-btn" onClick={() => setSelected([])}>{t('清空选择')}</button></>
              ) : null}
            </span>
            <div className="md-wiki-action-btns">
              <button type="button" className="md-btn" onClick={close}>{t('取消')}</button>
              <button
                type="button"
                className="md-btn is-primary"
                disabled={submitting || (isAttach ? !selected.length : (!selected.length && !title.trim()))}
                onClick={submit}
              >
                {submitting ? t('处理中…') : isAttach ? t('关联到当前作品') : t('创建灵感并打开')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

/** @returns {React.ReactElement|null} Confirmation dialog to promote new sources or synthesis back into the bound Wiki. */
export function WikiPromoteDialog() {
  const promote = useDesk(s => s.wikiPromote)
  const [mode, setMode] = React.useState('synthesis')
  const [note, setNote] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    if (!promote) return
    setMode(promote.mode ?? 'synthesis')
    setNote('')
    setSubmitting(false)
  }, [promote])

  if (!promote) return null
  const close = () => setDesk({ wikiPromote: null })
  const submit = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      const ok = await promoteWorkToWiki(promote.workId, { mode, note: note.trim() })
      if (ok) close()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog title={t('沉淀到 Wiki')} onClose={close} width={520}>
      <div className="md-wiki-promote" aria-busy={submitting}>
        <p className="md-muted">
          {t('作品助手会先对照 SCHEMA.md 与 index.md 列出拟新建或更新的 Wiki 页面，经你确认后再写入知识库，不会把口播草稿直接混入事实页。')}
        </p>
        <Segmented
          label={t('沉淀方式')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'synthesis', label: t('提炼对比或综合页') },
            { value: 'sources', label: t('沉淀新来源到 raw/') },
          ]}
        />
        <textarea
          rows={3}
          value={note}
          onChange={e => setNote(e.target.value)}
          placeholder={t('说明希望沉淀的核心对比、新发现或目标主题（可选）')}
          aria-label={t('沉淀说明')}
        />
        <div className="md-wiki-actions">
          <span className="md-muted">{t('完成后会自动关联回当前作品的参考资料')}</span>
          <div className="md-wiki-action-btns">
            <button type="button" className="md-btn" onClick={close}>{t('取消')}</button>
            <button type="button" className="md-btn is-primary" disabled={submitting} onClick={submit}>
              {submitting ? t('处理中…') : t('交给作品助手')}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
