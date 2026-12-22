// 创作与 Wiki 复盘中枢：过程复盘、发布反馈（定量 + 定性）、Wiki 专题转化覆盖与复盘档案。
import React from 'react'
import { hasManuscriptEdits, hasMetricCounts, METRIC_COUNTS } from '../src/review.js'
import { RuleEvidence } from './rules.jsx'
import { actOnReview, dispatchOps, fetchWikiReviewHub, getDesk, ingestFeedbackText, learnSkills, openItem, readWikiReviewFile, setDesk, useDesk } from './desk.js'
import { lang, plural, t, useLang } from './i18n.js'
import { confirmAction, Icon, Segmented } from './ui.jsx'
import { compact, dayKey, displayItem, fmtDate, platformChoices, posterOf } from './util.js'

const clip = (text, n) => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text)

/** 带数量的文字：英文在 1 时用单数那条 key；{s} 给共用词典里写成 piece{s} 的那种。 */
function count(n, one, other, vars = {}) {
  return t(plural(n, one, other), { n: Number(n).toLocaleString(), s: n === 1 ? '' : 's', ...vars })
}

function niceMax(value) {
  if (value <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 2.5, 5, 10].find(n => n * pow >= value) ?? 10
  return step * pow
}

function styleLabelOf(styleId, styles, wikiSkills = []) {
  if (!styleId) return null
  if (styleId.startsWith('skill:')) return wikiSkills.find(row => row.id === styleId || `skill:${row.skillName}` === styleId)?.name ?? styleId.slice('skill:'.length)
  return styles.find(row => row.id === styleId)?.name ?? null
}

/** @param {object} item - Registered work and version shown when requesting a review. */
export function openWorkReviewDialog(item) {
  setDesk({ dialog: {
    title: t('从本次修改提炼规则'), submitLabel: t('提炼规则'), initial: { feedback: '' },
    fields: [
      { name: 'work', type: 'hidden', label: item.title },
      { name: 'feedback', type: 'textarea', rows: 6, label: t('本次修改总结（可选）'),
        hint: t('比较已保存正文与 AI 原稿；可补充已接受的修改要求，待确认建议请注明') },
    ],
    onSubmit: values => learnSkills({ workId: item.id, feedback: values.feedback.trim(), expectedContent: item.content, throwOnError: true }),
  } })
}

/**
 * 打开「记录 / 编辑发布反馈」弹窗：定量指标全可选，支持记录读者反馈与累计快照口径。
 * @param {{items: object[], item?: object|null, metric?: object|null}} options
 */
export function openFeedbackDialog({ items = [], item = null, metric = null } = {}) {
  const realWorks = items.filter(row => !row.parentId && !row.sample)
  const targetItem = item ?? (metric?.itemId ? realWorks.find(row => row.id === metric.itemId) : null)
  const isEdit = Boolean(metric?.id)
  const initialDay = dayKey(metric?.date ?? new Date())
  const selected = id => realWorks.find(row => row.id === id)
  const canPublish = id => realWorks.some(row => row.id === id && row.status !== 'published')
  setDesk({
    dialog: {
      title: t(isEdit ? '编辑发布反馈' : '记录发布反馈'),
      submitLabel: t(isEdit ? '保存修改' : '保存反馈'),
      initial: {
        itemId: metric?.itemId ?? targetItem?.id ?? '',
        platform: metric?.platform ?? targetItem?.platform ?? '公众号',
        date: initialDay,
        markPublished: !isEdit,
        mode: metric && hasMetricCounts(metric) && !metric.cumulative ? 'delta' : 'cumulative',
        views: metric?.views ? String(metric.views) : '',
        likes: metric?.likes ? String(metric.likes) : '',
        comments: metric?.comments ? String(metric.comments) : '',
        shares: metric?.shares ? String(metric.shares) : '',
        saves: metric?.saves ? String(metric.saves) : '',
        note: metric?.note ?? '',
      },
      fields: [
        {
          name: 'itemId',
          label: t('对应作品'),
          onSelect: id => ({ platform: selected(id)?.platform || '公众号', markPublished: !isEdit }),
          type: 'select',
          options: [{ value: '', label: t('不关联作品（平台观察）') }, ...realWorks.map(row => ({ value: row.id, label: displayItem(row).title.slice(0, 32) }))],
        },
        { name: 'platform', label: t('平台'), type: 'select', options: platformChoices().map(v => ({ value: v, label: t(v) })) },
        { name: 'markPublished', label: t('同时将作品标为已发布并记录所选平台'), type: 'checkbox', visible: values => canPublish(values.itemId) },
        { name: 'date', label: t('日期'), type: 'date', required: true },
        {
          name: 'mode',
          visible: values => Boolean(values.itemId),
          label: t('数据口径'),
          type: 'select',
          options: [
            { value: 'cumulative', label: t('累计快照（同作品同平台只计最新一条）') },
            { value: 'delta', label: t('当日增量（按日累加）') },
          ],
        },
        {
          name: 'note',
          label: t('读者反馈 / 评论区问题 / 复盘体感'),
          type: 'textarea',
          rows: 4,
          placeholder: t('例：评论区都在追问小站点如何实测引用率；有人指出文中某基准版本已更新；开头切入较慢。'),
          hint: t('可只填定性反馈而不填数字，这些观察会在复盘时用于提炼规则和回哺 Wiki'),
        },
        { name: 'views', label: t('播放 / 阅读（可选）'), type: 'number', min: 0 },
        { name: 'likes', label: t('点赞（可选）'), type: 'number', min: 0 },
        { name: 'comments', label: t('评论（可选）'), type: 'number', min: 0 },
        { name: 'shares', label: t('转发 / 分享（可选）'), type: 'number', min: 0 },
        { name: 'saves', label: t('收藏（可选）'), type: 'number', min: 0 },
      ],
      onDelete: isEdit ? () => confirmAction({
        title: t('删除反馈记录'),
        message: t('确定删除这条发布反馈记录？此操作不可撤销。'),
        onConfirm: () => dispatchOps([{ op: 'delete_metric', id: metric.id }], { label: t('删除反馈记录'), throwOnError: true }),
      }) : undefined,
      onSubmit: values => {
        const note = String(values.note ?? '').trim()
        const counts = Object.fromEntries(METRIC_COUNTS.map(key => [key, Number(values[key] || 0)]))
        if (Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error(t('反馈指标必须是非负整数'))
        const numeric = hasMetricCounts(counts)
        if (!note && !numeric) throw new Error(t('请至少填写一段读者反馈或一项数据指标'))
        const itemId = values.itemId || null
        // Keep the original time on edits so a note change cannot reorder snapshots from the same day.
        const specifyDay = isEdit ? values.date !== initialDay : values.date !== dayKey(new Date())
        let date
        if (specifyDay) {
          const parsed = new Date(values.date + 'T12:00:00')
          if (Number.isNaN(parsed.getTime())) throw new Error(t('日期格式无效'))
          date = parsed.toISOString()
        }
        const ops = [{
          ...(isEdit ? { op: 'update_metric', id: metric.id } : { op: 'add_metric' }),
          itemId, platform: values.platform,
          ...(date ? { date } : {}),
          cumulative: Boolean(itemId && numeric && values.mode === 'cumulative'), ...counts, note,
        }]
        if (values.markPublished && canPublish(itemId) && getDesk().state.items.find(row => row.id === itemId)?.status !== 'published') {
          ops.push({ op: 'update_item', id: itemId, status: 'published', platform: values.platform })
        }
        return dispatchOps(ops, { label: t(isEdit ? '更新发布反馈' : '记录发布反馈'), atomic: true, throwOnError: true })
      },
    },
  })
}

function openPasteFeedbackDialog(workId = null) {
  setDesk({
    dialog: {
      title: t('粘贴总结或后台数据让助手录入'),
      submitLabel: t('交给助手解析'),
      initial: { text: '' },
      fields: [
        {
          name: 'text',
          label: t('直接粘贴平台后台数据、评论摘录或口述总结'),
          type: 'textarea',
          rows: 7,
          required: true,
          placeholder: t('例：公众号那篇 GEO 发了 3 天，阅读 2800、转发 80、点赞 65，评论区都在问个人博客怎么低成本监测被 AI 引用的情况。'),
          hint: t('无需整理表格格式；助手会自动匹配作品、区分累计快照，并保留读者问题与反例'),
        },
      ],
      onSubmit: async (values) => {
        const text = String(values.text ?? '').trim()
        if (!text) throw new Error(t('请先粘贴发布数据、评论摘录或复盘反馈'))
        await ingestFeedbackText({ text, workId })
      },
    },
  })
}

/** 单序列折线：十字准线 + 提示框，配一份可切换的表格。 */
function TrendChart({ daily: rows, field }) {
  const daily = rows.map(row => ({ ...row, value: row[field] }))
  const [hover, setHover] = React.useState(null)
  const box = React.useRef(null)
  const [size, setSize] = React.useState({ width: 640, height: 220 })
  React.useLayoutEffect(() => {
    const el = box.current
    if (!el) return undefined
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: Math.max(entry.contentRect.height, 140) }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const { width, height } = size
  const pad = { l: 44, r: 12, t: 12, b: 26 }
  const max = niceMax(Math.max(...daily.map(d => d.value)))
  const x = i => pad.l + (i / Math.max(daily.length - 1, 1)) * (width - pad.l - pad.r)
  const y = v => pad.t + (1 - v / max) * (height - pad.t - pad.b)
  const line = daily.map((d, i) => `${i ? 'L' : 'M'} ${x(i).toFixed(1)} ${y(d.value).toFixed(1)}`).join(' ')
  const area = `${line} L ${x(daily.length - 1).toFixed(1)} ${y(0)} L ${x(0).toFixed(1)} ${y(0)} Z`
  const ticks = [0, 0.5, 1].map(tick => tick * max)
  const labelEvery = Math.ceil(daily.length / Math.max(Math.floor(width / 72), 2))
  const onMove = (event) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - rect.left - pad.l) / (width - pad.l - pad.r)
    setHover(Math.max(0, Math.min(daily.length - 1, Math.round(ratio * (daily.length - 1)))))
  }
  const point = hover === null ? null : daily[hover]
  return (
    <div className="md-chart" ref={box}>
      <svg width={width} height={height} role="img" aria-label={t(field === 'views' ? '每日播放趋势，共 {n} 天，峰值 {peak}' : '每日互动趋势，共 {n} 天，峰值 {peak}', { n: daily.length, peak: compact(Math.max(...daily.map(d => d.value))) })} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map(tick => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={y(tick)} y2={y(tick)} className="md-chart-grid" />
            <text x={pad.l - 8} y={y(tick) + 4} textAnchor="end" className="md-chart-axis">{compact(tick)}</text>
          </g>
        ))}
        {daily.map((d, i) => (i % labelEvery === 0 ? <text key={d.date} x={x(i)} y={height - 6} textAnchor="middle" className="md-chart-axis">{Number(d.date.slice(5, 7))}/{Number(d.date.slice(8, 10))}</text> : null))}
        <path d={area} className="md-chart-area" />
        <path d={line} className="md-chart-line" pathLength="1" />
        {daily.length === 1 ? <circle cx={x(0)} cy={y(daily[0].value)} r="4.5" className="md-chart-dot" /> : null}
        {point ? (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={height - pad.b} className="md-chart-cross" />
            <circle cx={x(hover)} cy={y(point.value)} r="4.5" className="md-chart-dot" />
          </g>
        ) : null}
      </svg>
      {point ? (
        <div className="md-chart-tip" style={{ left: Math.max(0, Math.min(x(hover) + 12, width - 150)), top: Math.max(y(point.value) - 56, 0) }}>
          <small>{fmtDate(`${point.date}T12:00:00`)}</small>
          <b>{field === 'views' ? count(point.value, '1 播放', '{n} 播放') : count(point.value, '1 互动', '{n} 互动')}</b>
          {field === 'views' ? <small>{count(point.engaged, '1 互动', '{n} 互动')}</small> : null}
        </div>
      ) : null}
    </div>
  )
}

/** 说明趋势图的口径：累计快照按最新一条计入，不重复相加。 */
function TrendNote({ imported, skipped, cumulativeDeduped }) {
  const parts = []
  if (imported) parts.push(t('导入的内容按发布日记累计数'))
  if (cumulativeDeduped) parts.push(count(cumulativeDeduped, '1 条旧累计快照已自动去重', '{n} 条旧累计快照已自动去重'))
  const importedDuplicates = skipped - cumulativeDeduped
  if (importedDuplicates > 0) parts.push(count(importedDuplicates, '1 条重复的手动数据没有再算一遍', '{n} 条重复的手动数据没有再算一遍'))
  if (!parts.length) return null
  const text = parts.join(t('；'))
  return <span className="md-tile-meta" title={text}>{text}</span>
}

function Metric({ label, value, unit, wide }) {
  return <div className={`md-metric ${wide ? 'is-wide' : ''}`}><dt>{label}</dt><dd>{value}{unit ? <small>{unit}</small> : null}</dd></div>
}

function ReviewPreview({ row, onStale }) {
  const [doc, setDoc] = React.useState(null)
  const [error, setError] = React.useState(null)
  const [sending, setSending] = React.useState(false)
  const mounted = React.useRef(false)
  React.useEffect(() => {
    mounted.current = true
    let active = true
    setDoc(null)
    setError(null)
    readWikiReviewFile(row.path).then(
      file => { if (active) setDoc(file) },
      cause => { if (active) setError(cause.message || String(cause)) },
    )
    return () => { active = false; mounted.current = false }
  }, [row.path])
  if (error) return <p role="alert" className="md-setup-note is-error">{error}</p>
  if (!doc) return <div className="md-shimmer" aria-busy="true" />
  const send = async action => {
    setSending(true)
    try { await actOnReview(doc, action, { onStale }) } finally { if (mounted.current) setSending(false) }
  }
  return <>
    <textarea className="md-review-preview" readOnly rows={12} value={doc.text} aria-label={row.title} />
    {doc.truncated ? <small className="md-muted">{t('仅预览前 24000 字，助手会读取完整报告')}</small> : null}
    <div className="md-review-row-actions">
      <button type="button" className="md-btn is-small" disabled={sending} onClick={() => send('wiki')}>{t('按此复盘回哺 Wiki')}</button>
      <button type="button" className="md-btn is-small" disabled={sending} onClick={() => send('ideas')}>{t('按此复盘建新选题')}</button>
    </div>
    <small className="md-muted">{t('助手会先列出 Wiki 目标页和证据，等你确认后再写入')}</small>
  </>
}

export function InsightsView() {
  useLang()
  const items = useDesk(s => s.state.items)
  const metrics = useDesk(s => s.state.metrics)
  const skills = useDesk(s => s.state.skills)
  const styles = useDesk(s => s.state.styles)
  const wikiSkills = useDesk(s => s.wikiSkills ?? [])
  const activeStyleId = useDesk(s => s.state.activeStyleId)
  const data = useDesk(s => s.state.insights)
  const [show, setShow] = React.useState('chart')
  const [showAllReview, setShowAllReview] = React.useState(false)
  const [showAllRules, setShowAllRules] = React.useState(false)
  const [showAllFeedback, setShowAllFeedback] = React.useState(false)
  const [hub, setHub] = React.useState(null)
  const [hubError, setHubError] = React.useState(null)
  const [previewPath, setPreviewPath] = React.useState(null)
  const [refresh, reloadHub] = React.useReducer(n => n + 1, 0)
  const reviewStamp = useDesk(s => s.reviewStamp)

  const realWorks = React.useMemo(() => items.filter(row => !row.parentId && !row.sample), [items])
  const realMetrics = React.useMemo(() => {
    const own = metrics.filter(row => !row.sample)
    return own.length ? own : metrics
  }, [metrics])

  // The desk polls fresh objects. Reload the Wiki only when a value used by the archive or coverage changes.
  const hubKey = JSON.stringify(realWorks.map(item => [item.id, item.title, item.status, item.styleId, item.reviewPath,
    item.noteMetadata?.sources?.map(row => row?.reference)]))
  React.useEffect(() => {
    let current = true
    setHubError(null)
    fetchWikiReviewHub().then(
      result => { if (current) setHub(result) },
      cause => { if (current) setHubError(cause.message || String(cause)) },
    )
    return () => { current = false }
  }, [hubKey, reviewStamp, refresh])

  if (!data) return <div className="md-board-page"><div className="md-tile md-i-hero" /></div>

  const proposed = skills.filter(s => s.status === 'proposed' && (data.hasSample || !s.sample))
  const hasViews = data.views > 0
  const hasNumericMetrics = data.views > 0 || data.engaged > 0
  const barKey = data.platforms.length && data.platforms.every(p => p.views > 0) ? 'views' : 'engaged'
  const maxBar = Math.max(1, ...data.platforms.map(p => p[barKey]))
  const best = data.top[0]
  const bestItem = best && items.find(i => i.id === best.id)
  const heroPic = bestItem && posterOf(displayItem(bestItem))

  const metricsByItem = new Map()
  for (const row of realMetrics) {
    if (!row.itemId) continue
    const list = metricsByItem.get(row.itemId) ?? []
    list.push(row)
    metricsByItem.set(row.itemId, list)
  }

  // 待复盘队列：优先列出已改稿未复盘、已发布缺反馈、或近期成稿的作品
  const reviewQueue = realWorks
    .filter(item => item.content && (item.production?.completionKey || item.status === 'published' || item.status === 'ready'))
    .map(item => {
      const edited = hasManuscriptEdits(item)
      const itemMetrics = metricsByItem.get(item.id) ?? []
      const hasNote = itemMetrics.some(row => row.note?.trim())
      const reasons = []
      if (edited && !item.reviewPath) reasons.push(t('正文有修改，可提炼规则'))
      if (item.status === 'published' && !itemMetrics.length) reasons.push(t('已发布，尚未记录反馈'))
      else if (item.status === 'published' && !hasNote) reasons.push(t('尚缺读者定性反馈'))
      if (!reasons.length && !item.reviewPath) reasons.push(t('已成稿，可发起复盘'))
      const priority = (edited && !item.reviewPath ? 3 : 0) + (item.status === 'published' && !itemMetrics.length ? 2 : 0) + (!item.reviewPath ? 1 : 0)
      return { item, reasons, priority, metricCount: itemMetrics.length }
    })
    .filter(row => row.reasons.length)
    .sort((a, b) => (b.priority - a.priority) || String(b.item.createdAt || '').localeCompare(String(a.item.createdAt || '')))
  const visibleReviewQueue = showAllReview ? reviewQueue : reviewQueue.slice(0, 6)
  const visibleProposed = showAllRules ? proposed : proposed.slice(0, 5)
  const feedbackRows = [...realMetrics].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  const visibleFeedback = showAllFeedback ? feedbackRows : feedbackRows.slice(0, 20)

  const sortedTopics = [...(hub?.topics ?? [])].sort((a, b) => {
    if ((a.workCount === 0) !== (b.workCount === 0)) return a.workCount === 0 ? -1 : 1
    if (b.contestedCount !== a.contestedCount) return b.contestedCount - a.contestedCount
    return b.pageCount - a.pageCount
  })

  const actions = (
    <div className="md-hero-actions">
      <button type="button" className="md-pill" onClick={() => openFeedbackDialog({ items })}><Icon name="plus" size={14} />{t('记录反馈')}</button>
      <button type="button" className="md-pill" onClick={() => openPasteFeedbackDialog()}><Icon name="chat" size={14} />{t('粘贴总结让助手录')}</button>
      <button type="button" className="md-pill is-accent" onClick={() => learnSkills({ scope: 'periodic' })}><Icon name="spark" size={14} />{t('发起阶段复盘')}</button>
    </div>
  )

  const summary = hub?.summary

  return (
    <div className="md-board-page">
      <div className="md-insights-hub">
        <section className="md-tile md-i-hero">
          <div className="md-hero-copy">
            {hasNumericMetrics ? (
              <h1 className="md-i-line">
                <b>{count(data.published, '已发布 1 篇', '已发布 {n} 篇')}</b> · <b>{hasViews ? t(plural(data.views, '1 次播放', '{n} 次播放'), { n: compact(data.views) }) : t(plural(data.engaged, '1 次互动', '{n} 次互动'), { n: compact(data.engaged) })}</b>{best ? t('，') : t('。')}
                {best ? <><br />{t('表现最好的是')} {heroPic ? <img className="md-inline-pic" src={heroPic} alt="" draggable={false} /> : null} <b>{clip(best.title, lang() === 'en' ? 30 : 14)}</b>{t('。')}</> : null}
              </h1>
            ) : (
              <h1 className="md-i-line">
                {t('复盘不只看播放量，')}
                <br />
                {summary?.totalTopics
                  ? t('从改稿、读者反馈与 {n} 个 Wiki 子专题中提炼下一篇。', { n: summary.totalTopics })
                  : t('从每次改稿与读者反馈中提炼可复用的写作规则。')}
              </h1>
            )}
            {actions}
          </div>
          <dl className="md-metrics">
            {hasNumericMetrics && hasViews ? <Metric label={t('互动率')} value={(data.engagementRate * 100).toFixed(1)} unit="%" /> : null}
            {hasNumericMetrics ? <Metric label={t('总互动')} value={compact(data.engaged)} /> : <Metric label={t('作品')} value={realWorks.length} unit={lang() === 'en' ? '' : t('篇')} />}
            <Metric label={t('读者反馈')} value={data.feedbackCount ?? 0} unit={lang() === 'en' ? '' : t('条')} />
            {summary?.totalTopics ? (
              <Metric label={t('专题覆盖')} value={`${summary.coveredTopics}/${summary.totalTopics}`} />
            ) : (
              <Metric label={t('复盘档案')} value={summary?.reviewCount ?? 0} unit={lang() === 'en' ? '' : t('份')} />
            )}
          </dl>
          {data.hasSample ? <span className="md-i-sample">{t('示例数据')}</span> : null}
        </section>

        <div className="md-review-grid">
          <section className="md-tile md-review-card">
            <header className="md-tile-head">
              <h2>{t('待复盘与改稿学习')}</h2>
              <span className="md-tile-meta">{t('无需等待流量，改稿后即可提炼')}</span>
            </header>
            <div className="md-review-list">
              {reviewQueue.length ? visibleReviewQueue.map(({ item, reasons, metricCount }) => {
                const styleName = styleLabelOf(item.styleId === undefined ? activeStyleId : item.styleId, styles, wikiSkills)
                return (
                  <div key={item.id} className="md-review-row">
                    <div className="md-review-row-main">
                      <button type="button" className="md-review-title-btn" onClick={() => openItem(item.id)}>
                        {displayItem(item).title}
                      </button>
                      <div className="md-review-meta">
                        <span>{reasons.join(' · ')}</span>
                        {styleName ? <span className="md-wiki-badge">{styleName}</span> : null}
                        {metricCount ? <span>{count(metricCount, '1 条反馈', '{n} 条反馈')}</span> : null}
                      </div>
                    </div>
                    <div className="md-review-row-actions">
                      <button type="button" className="md-btn is-small" onClick={() => openFeedbackDialog({ items, item })}>{t('记反馈')}</button>
                      <button type="button" className="md-btn is-small" onClick={() => openWorkReviewDialog(item)}>{t('复盘提炼')}</button>
                    </div>
                  </div>
                )
              }) : (
                <p className="md-muted">{t('完成一篇成稿或修改后，这里会出现可直接复盘与提炼规则的作品。')}</p>
              )}
              {reviewQueue.length > 6 ? (
                <button type="button" className="md-link-btn" aria-expanded={showAllReview} onClick={() => setShowAllReview(value => !value)}>
                  {showAllReview ? t('收起') : t('展开全部（{n}）', { n: reviewQueue.length })}
                </button>
              ) : null}
            </div>
          </section>

          <section className="md-tile md-review-card">
            <header className="md-tile-head">
              <h2>{t('待审规则提案')}</h2>
              <span className="md-grow" />
              <button type="button" className="md-pill is-small" onClick={() => learnSkills({ scope: 'periodic' })}><Icon name="spark" size={13} />{t('提炼规则')}</button>
            </header>
            <div className="md-i-advice-list">
              {proposed.length ? visibleProposed.map(skill => {
                const unavailable = Boolean(skill.content && skill.content.status !== 'ready')
                return (
                  <div key={skill.id} className="md-i-tip">
                    <strong>{skill.name}</strong>
                    <p>{skill.rule}</p>
                    {unavailable ? <p className="md-setup-note is-error" role="alert">{skill.content.error || t('规则文件尚不可用，请修复并刷新后启用')}</p> : null}
                    <RuleEvidence skill={skill} skills={skills} />
                    <div className="md-i-tip-actions">
                      <button type="button" className="md-pill is-small" disabled={unavailable} onClick={() => dispatchOps([{ op: 'update_skill', id: skill.id, status: 'active' }], { label: t('启用规则「{name}」', { name: skill.name }) })}>{t('写进规则')}</button>
                      <button type="button" className="md-pill is-small" onClick={() => confirmAction({
                        title: t('拒绝规则提案'),
                        message: t('确定拒绝并删除规则「{name}」？', { name: skill.name }),
                        onConfirm: () => dispatchOps([{ op: 'delete_skill', id: skill.id }], { label: t('删除规则「{name}」', { name: skill.name }), throwOnError: true }),
                      })}>{t('拒绝')}</button>
                    </div>
                  </div>
                )
              }) : <p className="md-muted">{t('点「发起阶段复盘」或在单篇作品中点「复盘提炼」，从改稿与读者反馈里沉淀可复用规则。')}</p>}
              {proposed.length > 5 ? (
                <button type="button" className="md-link-btn" aria-expanded={showAllRules} onClick={() => setShowAllRules(value => !value)}>
                  {showAllRules ? t('收起') : t('展开全部（{n}）', { n: proposed.length })}
                </button>
              ) : null}
            </div>
          </section>
        </div>

        <section className="md-tile md-review-card md-wiki-coverage">
          <header className="md-tile-head">
            <h2>{t('Wiki 知识转化覆盖')}</h2>
            {summary?.totalPages ? (
              <span className="md-tile-meta">
                {t('已转化 {pages}/{totalPages} 知识页 · 已覆盖 {topics}/{totalTopics} 子专题', {
                  pages: summary.coveredPages,
                  totalPages: summary.totalPages,
                  topics: summary.coveredTopics,
                  totalTopics: summary.totalTopics,
                })}
              </span>
            ) : null}
            <span className="md-grow" />
            {hub?.uncoveredContested?.length ? (
              <button
                type="button"
                className="md-pill is-small"
                onClick={() => setDesk({ wikiPicker: { mode: 'create', initialSignal: 'contested', uncoveredPaths: hub.uncoveredContested.map(page => page.path) } })}
              >
                <Icon name="spark" size={13} />
                {t('未挖争议选题 ({n})', { n: hub.uncoveredContested.length })}
              </button>
            ) : null}
            <button type="button" className="md-btn is-small" onClick={reloadHub}>{t('刷新')}</button>
          </header>
          {hubError ? <p className="md-setup-note is-error">{hubError}</p> : null}
          {sortedTopics.length ? (
            <div className="md-coverage-grid">
              {sortedTopics.map(topic => (
                <button
                  key={topic.name}
                  type="button"
                  className={`md-coverage-chip ${topic.workCount ? 'is-covered' : 'is-untapped'}`}
                  onClick={() => setDesk({ wikiPicker: { mode: 'create', initialTopic: topic.name } })}
                  title={t('点击从「{topic}」子专题直接选题创作', { topic: topic.name })}
                >
                  <div className="md-coverage-chip-head">
                    <strong>{topic.name}</strong>
                    {topic.contestedCount ? <span className="md-wiki-badge is-contested">{t('{n} 争议', { n: topic.contestedCount })}</span> : null}
                  </div>
                  <div className="md-coverage-chip-meta">
                    <span>{count(topic.pageCount, '1 知识页', '{n} 知识页')}</span>
                    <span>·</span>
                    <span>{topic.workCount ? count(topic.workCount, '已写 1 篇', '已写 {n} 篇') : t('尚未转化')}</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <p className="md-muted md-review-pad">{t('绑定 Wiki 并包含主题目录后，这里会展示各子专题的知识转化情况与未挖选题。')}</p>
          )}
        </section>

        <div className="md-review-grid">
          <section className="md-tile md-review-card">
            <header className="md-tile-head">
              <h2>{t('Wiki 复盘档案')}</h2>
              <span className="md-tile-meta">notes/reviews/</span>
              <span className="md-grow" />
              <span className="md-tile-meta">{hub?.reviewsTruncated ? t('已列出 {n} 份，档案已截取', { n: hub.reviews.length }) : count(hub?.reviews?.length ?? 0, '1 份', '{n} 份')}</span>
            </header>
            <div className="md-review-list">
              {hub?.reviews?.length ? hub.reviews.map(row => (
                <div key={row.path} className="md-review-archive-item">
                  <div className="md-review-row">
                    <div className="md-review-row-main">
                      <strong>{row.title}</strong>
                      <div className="md-review-meta">
                        <span>{row.path}</span>
                        <span>{fmtDate(row.updatedAt)}</span>
                      </div>
                      {row.excerpt ? <p className="md-review-excerpt">{row.excerpt}</p> : null}
                    </div>
                    <div className="md-review-row-actions">
                      {row.workId ? <button type="button" className="md-btn is-small" onClick={() => openItem(row.workId)}>{t('打开作品')}</button> : null}
                      <button type="button" className="md-btn is-small" aria-expanded={previewPath === row.path} onClick={() => setPreviewPath(prev => prev === row.path ? null : row.path)}>
                        {previewPath === row.path ? t('收起') : t('阅读')}
                      </button>
                    </div>
                  </div>
                  {previewPath === row.path ? <ReviewPreview key={row.updatedAt} row={row} onStale={reloadHub} /> : null}
                </div>
              )) : (
                <p className="md-muted">{t('还没有归档的复盘报告。发起单篇或阶段复盘后，报告会自动保存到 notes/reviews/ 并在这里展示。')}</p>
              )}
            </div>
          </section>

          <section className="md-tile md-review-card">
            <header className="md-tile-head">
              <h2>{t('发布反馈明细')}</h2>
              <span className="md-grow" />
              <button type="button" className="md-btn is-small" onClick={() => openFeedbackDialog({ items })}>{t('新增')}</button>
            </header>
            <div className="md-review-list">
              {feedbackRows.length ? visibleFeedback
                .map(row => {
                  const linked = row.itemId ? items.find(item => item.id === row.itemId) : null
                  const stats = [
                    row.views ? count(row.views, '1 阅读', '{n} 阅读', { n: compact(row.views) }) : '',
                    row.likes ? count(row.likes, '1 赞', '{n} 赞', { n: compact(row.likes) }) : '',
                    row.comments ? count(row.comments, '1 评', '{n} 评', { n: compact(row.comments) }) : '',
                    row.shares ? count(row.shares, '1 转', '{n} 转', { n: compact(row.shares) }) : '',
                    row.saves ? count(row.saves, '1 藏', '{n} 藏', { n: compact(row.saves) }) : '',
                  ].filter(Boolean)
                  return (
                    <div key={row.id} className="md-review-row">
                      <div className="md-review-row-main">
                        <div className="md-review-meta">
                          <strong>{linked ? displayItem(linked).title : t('平台观察')}</strong>
                          <span className="md-wiki-badge">{t(row.platform)}</span>
                          <span>{row.date ? fmtDate(row.date) : ''}</span>
                          {row.itemId && row.cumulative && hasMetricCounts(row) ? <span className="md-wiki-badge">{t('累计快照')}</span> : null}
                        </div>
                        {stats.length ? <div className="md-review-stats">{stats.join(' · ')}</div> : null}
                        {row.note ? <p className="md-review-note">{row.note}</p> : null}
                      </div>
                      {!row.sample ? (
                        <div className="md-review-row-actions">
                          <button type="button" className="md-btn is-small" onClick={() => openFeedbackDialog({ items, metric: row })}>{t('编辑')}</button>
                        </div>
                      ) : null}
                    </div>
                  )
                }) : (
                  <p className="md-muted">{t('还没有发布反馈记录。发布后点「记录反馈」或直接粘贴后台数据与评论摘录，助手会自动匹配作品并记下读者问题。')}</p>
                )}
              {feedbackRows.length > 20 ? (
                <button type="button" className="md-link-btn" aria-expanded={showAllFeedback} onClick={() => setShowAllFeedback(value => !value)}>
                  {showAllFeedback ? t('收起') : t('展开全部（{n}）', { n: feedbackRows.length })}
                </button>
              ) : null}
            </div>
          </section>
        </div>

        {hasNumericMetrics ? (
          <div className="md-insights-charts">
            <section className="md-tile md-i-trend">
              <header className="md-tile-head">
                <h2>{hasViews ? t('每日播放') : t('每日互动')}</h2>
                <TrendNote imported={data.imported} skipped={data.skipped} cumulativeDeduped={data.cumulativeDeduped} />
                <span className="md-grow" />
                <Segmented label={t('显示方式')} value={show} onChange={setShow} options={[{ value: 'chart', label: t('图') }, { value: 'table', label: t('表') }]} />
              </header>
              {show === 'chart' ? <div className="md-i-chart"><TrendChart daily={data.daily} field={hasViews ? 'views' : 'engaged'} /></div> : (
                <div className="md-i-table">
                  <table className="md-table is-plain">
                    <thead><tr><th>{t('日期')}</th>{hasViews ? <th className="is-num">{t('播放')}</th> : null}<th className="is-num">{t('互动')}</th></tr></thead>
                    <tbody>{[...data.daily].reverse().map(d => <tr key={d.date}><td>{lang() === 'en' ? fmtDate(`${d.date}T12:00:00`) : d.date}</td>{hasViews ? <td className="is-num">{d.views.toLocaleString()}</td> : null}<td className="is-num">{d.engaged.toLocaleString()}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="md-tile md-i-platforms">
              <header className="md-tile-head"><h2>{t('平台分布')}</h2><span className="md-tile-meta">{barKey === 'views' ? t('播放') : t('互动')}</span></header>
              <ul className="md-bars" aria-label={barKey === 'views' ? t('各平台播放') : t('各平台互动')}>
                {data.platforms.map(platform => (
                  <li key={platform.platform} title={t(platform.views ? '{platform}：{views} 播放，{likes} 赞，{saves} 收藏' : '{platform}：{likes} 赞，{saves} 收藏', { platform: t(platform.platform), views: platform.views.toLocaleString(), likes: platform.likes.toLocaleString(), saves: platform.saves.toLocaleString() })}>
                    <span>{t(platform.platform)}</span>
                    <b>{compact(platform[barKey])}</b>
                    <span className="md-bar-track"><i style={{ width: `${(platform[barKey] / maxBar) * 100}%` }} /></span>
                  </li>
                ))}
              </ul>
            </section>

            {data.top.length ? (
              <section className="md-tile md-i-top">
                <header className="md-tile-head"><h2>{t('表现最好的内容')}</h2></header>
                <ol className="md-top">
                  {data.top.slice(0, 6).map((row, index) => {
                    const item = items.find(i => i.id === row.id)
                    const poster = item && posterOf(displayItem(item))
                    const styleName = styleLabelOf(row.styleId, styles, wikiSkills)
                    return (
                      <li key={row.id}>
                        <button type="button" onClick={() => openItem(row.id)}>
                          <span className="md-top-rank">{index + 1}</span>
                          <span className="md-thumb">{poster ? <img src={poster} alt="" loading="lazy" /> : null}</span>
                          <span className="md-top-title">
                            <strong>{row.title}</strong>
                            <small>
                              {[
                                row.platform ? t(row.platform) : '',
                                styleName || '',
                                row.wikiCount ? count(row.wikiCount, '1 Wiki 来源', '{n} Wiki 来源') : '',
                                count(row.likes, '1 赞', '{n} 赞', { n: compact(row.likes) }),
                                count(row.saves, '1 收藏', '{n} 收藏', { n: compact(row.saves) }),
                              ].filter(Boolean).join(' · ')}
                            </small>
                          </span>
                          <b>{row.views ? compact(row.views) : t(plural(row.engaged, '1 互动', '{n} 互动'), { n: compact(row.engaged) })}</b>
                        </button>
                      </li>
                    )
                  })}
                </ol>
              </section>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
