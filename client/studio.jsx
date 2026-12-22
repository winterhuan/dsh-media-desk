import { bundleWikiArtifact, captureUrl, draftOutlineFromWiki, fetchBlogPublicationEntry, manuscriptVersion, readWorkSource } from './desk.js'
import { hasManuscriptEdits } from '../src/review.js'
import { openFeedbackDialog, openWorkReviewDialog } from './insights.jsx'
// 作品会话、当前稿件与按需生成的视觉素材。
import React from 'react'
import { ChatPanel } from './chat.jsx'
import { downloadCover } from './cover.js'
import { cancelProduce, closeItem, dispatchOps, readWork, regenAsset, registerWorkFile, relinkWorkFile, revealSaved, runProduce, saveProduced, selectWorkLanguage, setDesk, toast, useDesk, watchProduction } from './desk.js'
import { plural, t } from './i18n.js'
import { NativeSessionButton } from './native-session.jsx'
import { Icon, IconButton, confirmAction } from './ui.jsx'
import { PLATFORM_URL, SPRING_SNAP, SPRING_SOFT, STATUSES, STATUS_LABEL, STYLE_CATEGORIES, fmtDate, fmtWhen, normalizePublishedUrl, platformChoices, reducedMotion, renderMarkdown, stripManagedBundle, styleIcon, textLength, toLocalInput } from './util.js'

const isBusy = asset => ['pending', 'running'].includes(asset?.status)

function AutoText({ value, content, onCommit, className, label, disabled }) {
  const [draft, setDraft] = React.useState(value ?? '')
  const [editing, setEditing] = React.useState(false)
  const editingRef = React.useRef(false)
  const ref = React.useRef(null)
  const origin = React.useRef(null)
  const setEdit = (next) => {
    editingRef.current = next
    setEditing(next)
  }
  React.useEffect(() => { if (!editing) setDraft(value ?? '') }, [value, editing])
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])
  return (
    <textarea ref={ref} rows={1} aria-label={label} className={className} value={draft} disabled={disabled}
      onFocus={() => {
        if (!editingRef.current) origin.current = { value: value ?? '', version: content ? { revision: content.revision, sha256: content.sha256 } : null }
        setEdit(true)
      }}
      onChange={e => setDraft(e.target.value)} onBlur={async () => {
        if (!editingRef.current) return
        const originValue = origin.current?.value ?? ''
        if (draft.trim() && draft !== originValue) {
          const applied = await onCommit(draft, origin.current?.version ?? null)
          if (applied === null) {
            setEdit(false)
            setDraft(value ?? '')
            return
          }
        } else {
          setDraft(value ?? '')
        }
        setEdit(false)
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        setEdit(false)
        setDraft(value ?? '')
        ref.current.blur()
      }} />
  )
}

function askAbout(label, text = '', version = null) {
  setDesk({ chatQuote: { label, text, version }, studioDock: true })
}

function openWorkFileDialog(item) {
  const content = item.content
  setDesk({ dialog: {
    title: content ? t('重新关联作品文件') : t('登记作品文件'),
    submitLabel: content ? t('重新关联') : t('登记'),
    initial: { relativePath: content?.relativePath ?? `works/${item.id}-${item.language ?? 'und'}.md`, language: content?.language ?? item.language ?? 'und' },
    fields: [
      { name: 'identity', type: 'hidden', label: t('作品身份：{id}', { id: item.id }) },
      ...(content ? [
        { name: 'root', type: 'hidden', label: t('Notes 目录：{path}', { path: content.notesRoot }) },
        { name: 'language', type: 'hidden', label: t('作品语言：{language}', { language: content.language }) },
      ] : [{ name: 'language', type: 'select', label: t('作品语言'), required: true, options: [
        { value: 'zh', label: t('中文') }, { value: 'en', label: t('英文') }, { value: 'und', label: t('未知语言（und）') },
      ] }]),
      { name: 'relativePath', label: t('作品文件'), required: true, hint: t('填写作品所属 Notes 目录中的 works/*.md 路径，文件头的身份和语言须与此作品一致') },
    ],
    onSubmit: values => content ? relinkWorkFile(item.id, values.relativePath.trim()) : registerWorkFile(item.id, values.language, values.relativePath.trim()),
  } })
}

/** 一张图。空的时候只有底色和淡淡的记号，不放文字。 */
function Plate({ asset, paper = false, mark = null, alt = '', onOpen, onRetry }) {
  const status = asset?.status ?? 'idle'
  const clickable = Boolean(asset?.src && onOpen)
  const retry = onRetry && ['failed', 'skipped', 'idle'].includes(status) && !asset?.src
  return (
    <div className={`md-plate ${paper ? 'is-paper' : 'is-wash'} ${clickable ? 'is-clickable' : ''}`} data-status={status} onClick={clickable ? onOpen : undefined} role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined} onKeyDown={clickable ? (event) => { if (event.key === 'Enter') onOpen(event) } : undefined} aria-label={clickable ? t('查看 {name}', { name: alt }).trim() : undefined}>
      {asset?.src ? <img key={asset.src} src={asset.src} alt={alt} draggable={false} /> : mark ? <span className="md-plate-mark" aria-hidden="true">{mark}</span> : null}
      {retry ? <button type="button" className="md-plate-failed" title={asset?.error} onClick={(event) => { event.stopPropagation(); onRetry() }}><Icon name="refresh" size={12} />{status === 'failed' ? t('没画成，重画') : t('画这张')}</button>
        : status === 'failed' ? <span className="md-plate-failed" title={asset.error}><Icon name="refresh" size={12} />{t('没画成')}</span> : null}
    </div>
  )
}

/** 进度：放在对话栏里，像助手在汇报。 */
function ProgressCard({ production, live, settings }) {
  const running = production.status === 'running'
  const ready = settings?.imageReady && production.withImages !== false
  const words = textLength(stripManagedBundle(production.article || ''))
  const visuals = [production.cover, ...(production.images ?? [])].filter(Boolean)
  const shots = production.shots ?? []
  const count = list => list.filter(a => a.src).length
  const planned = production.stage !== 'brief'
  const waiting = live?.pendingInput?.length > 0
  const steps = [
    { label: t('标题和封面字'), done: planned, active: !planned },
    { label: production.article ? t('{n} 字', { n: words, s: plural(words, '', 's') }) : t(production.format === 'article' ? '文章' : '脚本'), done: Boolean(production.article), active: planned && !production.article },
    ...(ready && planned ? [
      { label: t('封面和配图 {done}/{total}', { done: count(visuals), total: visuals.length }), done: planned && visuals.length > 0 && !visuals.some(isBusy), active: visuals.some(isBusy) },
      ...(shots.length ? [{ label: t('分镜 {done}/{total}', { done: count(shots), total: shots.length }), done: !shots.some(isBusy), active: shots.some(isBusy) }] : []),
    ] : []),
  ]
  return (
    <div className="md-progress-card">
      {waiting ? <p className="md-idea-hint">{live?.pendingInput.includes('approval') ? t('请在对话中批准或拒绝操作') : t('请在对话中回答问题')}</p> : null}
      {steps.map((step, index) => (
        <div key={index} className={`md-progress-step ${step.done ? 'is-done' : step.active && running && (!waiting || index > 1) ? 'is-active' : ''}`}>
          <i>{step.done ? <Icon name="check" size={10} stroke={2.6} /> : null}</i>
          <span>{step.active && running && (!waiting || index > 1) ? <span className="md-shimmer">{step.label}</span> : step.label}</span>
        </div>
      ))}
      {running ? <button type="button" className="md-link-btn" onClick={() => cancelProduce(production.id)}>{t('取消')}</button> : null}
    </div>
  )
}

/** 灵感的正文：尚未成稿时显示灵感笔记；成稿后正文已在右侧展示，避免在窄对话栏重复撑满页面。 */
function IdeaBody({ item, disabled }) {
  const body = item.body ?? ''
  const hasManuscript = Boolean(item.production?.article || item.production?.completionKey)
  const long = body.length > 90 || body.split('\n').length > 4
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => setOpen(false), [item.id])
  if (!body || hasManuscript) return null
  return (
    <div className="md-idea-body-wrap">
      <div className={`md-idea-body-clip ${long && !open ? 'is-clipped' : ''}`}>
        <AutoText key={item.id} className="md-idea-body" label={t('灵感正文')} value={body} content={item.content} disabled={disabled} onCommit={(next, version) => dispatchOps([{ op: 'update_item', id: item.id, body: next }], { label: t('修改正文'), silent: true, expectedContent: version ? { [item.id]: version } : {} })} />
      </div>
      {long ? <button type="button" className="md-link-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? t('收起') : t('展开全文')}</button> : null}
    </div>
  )
}

const FORMAT_OPTIONS = [
  { id: 'script', label: '脚本', hint: '口播脚本：一句话一行，一段一段' },
  { id: 'article', label: '文章', hint: '文章：一个一个自然段' },
]

/** 对话栏顶部：这条灵感，以及唯一的入口。 */
function IdeaCard({ item, live, settings, choices, onChoices }) {
  const production = item.production
  const running = production?.status === 'running'
  const styles = useDesk(s => s.state.styles ?? [])
  const wikiSkills = useDesk(s => s.wikiSkills ?? [])
  const defaultStyleId = useDesk(s => s.state.activeStyleId)
  const activeId = item.styleId === undefined ? defaultStyleId : item.styleId
  const withImages = choices.withImages
  const canStart = !production || !['running', 'done'].includes(production.status)
  const format = choices.format
  const [outlining, setOutlining] = React.useState(false)
  const startOutline = async () => {
    if (outlining || running) return
    setOutlining(true)
    try { await draftOutlineFromWiki(item.id, format) } finally { setOutlining(false) }
  }
  return (
    <div className="md-idea-card">
      <span className="md-idea-label">{t('灵感')} · {fmtDate(item.createdAt)}</span>
      <AutoText key={item.id} className="md-idea-text" label={t('灵感')} value={item.title} content={item.content} disabled={running || item.content && item.content.status !== 'ready'} onCommit={(title, version) => dispatchOps([
        item.production ? { op: 'update_production', id: item.id, title } : { op: 'update_item', id: item.id, title },
      ], { label: t('修改灵感'), silent: true, expectedContent: version ? { [item.id]: version } : {} })} />
      {item.captureStatus ? <p className="md-idea-hint" role="status">{t(item.captureStatus === 'complete' ? '来源已保存' : item.captureStatus === 'failed' ? '摄取未完成' : '摄取任务已发送，请查看助手')}{item.captureError ? ` · ${item.captureError}` : ''}{item.captureStatus === 'failed' ? <button type="button" onClick={() => captureUrl(item.url, { id: item.id })}>{t('重试摄取')}</button> : null}</p> : null}
      <IdeaBody item={item} disabled={running || Boolean(item.content && item.content.status !== 'ready')} />
      {!running ? (
        <div className="md-style-pick" role="radiogroup" aria-label={t('体裁')}>
          <span>{t('体裁')}</span>
          <div className="md-format-seg">
            {FORMAT_OPTIONS.map(option => (
              <button type="button" key={option.id} role="radio" aria-checked={format === option.id} className={format === option.id ? 'is-on' : ''} title={t(option.hint)}
                onClick={() => { if (format !== option.id) onChoices({ format: option.id }) }}>{t(option.label)}</button>
            ))}
          </div>
        </div>
      ) : null}
      {!running && production?.status === 'done' && (production.format ?? 'script') !== format ? <p className="md-idea-hint">{t('这篇是按另一种体裁写的，重新成稿后生效。')}</p> : null}
      {!running ? (
        <label className="md-style-pick is-follow">
          <span>{t('本作品风格')}</span>
          <select aria-label={t('风格')} value={activeId ?? ''} onChange={e => dispatchOps([{ op: 'update_item', id: item.id, styleId: e.target.value || null }], { label: t('切换风格'), silent: true })}>
            <option value="">{t('默认')}</option>
            {wikiSkills.length ? <optgroup label={t('Wiki 写作技能')}>{wikiSkills.map(skill => <option key={skill.id} value={skill.id}>📚 {skill.name}{skill.checkerScript ? ` · ${t('含检查器')}` : ''}</option>)}</optgroup> : null}
            {styles.some(style => !style.preset) ? <optgroup label={t('我的风格')}>{styles.filter(style => !style.preset).map(style => <option key={style.id} value={style.id}>{styleIcon(style)} {style.name}</option>)}</optgroup> : null}
            {STYLE_CATEGORIES.map(name => <optgroup key={name} label={t(name)}>{styles.filter(style => style.preset && style.category === name).map(style => <option key={style.id} value={style.id}>{styleIcon(style)} {style.name}</option>)}</optgroup>)}
          </select>
        </label>
      ) : null}
      {canStart ? <div className="md-go-row">
        <button type="button" className="md-go" onClick={() => runProduce(item.id, choices)}>{t('一键成稿')}</button>
        <button type="button" className="md-btn is-small md-outline-btn" disabled={outlining} title={t('先结合 Wiki 机制、反例与争议点拟出候选角度和提纲，确认后再成稿')} onClick={startOutline}>{outlining ? t('拟纲中…') : t('先拟提纲')}</button>
        <label className="md-go-option"><input type="checkbox" checked={withImages} onChange={e => onChoices({ withImages: e.target.checked })} />{t('生成图片')}</label>
      </div> : null}
      {running ? <ProgressCard production={{ ...production, id: item.id }} live={live} settings={settings} /> : null}
      {production?.status === 'failed' ? <p className="md-idea-hint is-error">{production.error}</p> : null}
      {canStart && !withImages ? <p className="md-idea-hint">{t('这次只出文字版，之后仍可以单张补画。')}</p> : null}
      {canStart && withImages && !settings?.imageReady ? <p className="md-idea-hint">{t('接入生图模型后，封面和分镜也会画好。')}<button type="button" onClick={() => setDesk({ settingsOpen: true })}>{t('去接入')}</button></p> : null}
      {production?.notice ? <p className="md-idea-hint">{production.notice}</p> : null}
    </div>
  )
}

/** 视频封面：画面叠大字。没有画面时是一张渐变的纯文字封面。 */
function Poster({ production, item, onOpen, onRetry }) {
  const src = production?.cover?.src ?? (!production ? item.media?.poster ?? (item.media?.src && item.kind !== 'video' ? item.media.src : null) : null)
  const text = production?.stage === 'brief' ? '' : production?.coverText || production?.title || ''
  const status = production?.cover?.status ?? 'idle'
  return (
    <div className={`md-poster ${src ? '' : 'is-type'}`} data-status={status} onClick={production?.cover?.src ? onOpen : undefined} role={production?.cover?.src ? 'button' : undefined}>
      {src ? <img key={src} src={src} alt={t('视频封面')} draggable={false} /> : null}
      {text ? <b>{text}</b> : null}
      {onRetry && ['failed', 'skipped'].includes(status) ? <button type="button" className="md-plate-failed" title={production?.cover?.error} onClick={(event) => { event.stopPropagation(); onRetry() }}><Icon name="refresh" size={12} />{status === 'failed' ? t('封面没画成，重画') : t('画封面')}</button> : null}
    </div>
  )
}

function Stat({ icon, value, unit }) {
  return <span className="md-hero-stat"><Icon name={icon} size={13} /><b>{value}</b>{unit}</span>
}

/** Studio 顶部元数据：状态、目标平台、置顶与标签。 */
function HeroMeta({ item }) {
  const [tagDraft, setTagDraft] = React.useState('')
  React.useEffect(() => setTagDraft(''), [item.id])
  const tags = item.tags ?? []
  const addTag = () => {
    const value = tagDraft.trim().replace(/^#/, '')
    if (!value) return
    setTagDraft('')
    if (tags.includes(value)) return
    dispatchOps([{ op: 'update_item', id: item.id, tags: [...tags, value] }], { label: t('添加标签'), silent: true })
  }
  const removeTag = tag => dispatchOps([{ op: 'update_item', id: item.id, tags: tags.filter(row => row !== tag) }], { label: t('移除标签'), silent: true })
  return (
    <div className="md-hero-meta-row">
      <label className="md-hero-meta-field">
        <span>{t('状态')}</span>
        <select aria-label={t('状态')} value={item.status ?? 'idea'} onChange={event => {
          const status = event.target.value
          if (status && status !== item.status) dispatchOps([{ op: 'set_status', id: item.id, status }], { label: t('修改状态') })
        }}>
          {STATUSES.map(status => <option key={status} value={status}>{t(STATUS_LABEL[status])}</option>)}
        </select>
      </label>
      <label className="md-hero-meta-field">
        <span>{t('目标平台')}</span>
        <select aria-label={t('目标平台')} value={item.platform ?? ''} onChange={event => dispatchOps([{ op: 'update_item', id: item.id, platform: event.target.value || null }], { label: t('修改平台'), silent: true })}>
          <option value="">{t('未选择')}</option>
          {platformChoices().map(platform => <option key={platform} value={platform}>{t(platform)}</option>)}
        </select>
      </label>
      <button type="button" className={`md-pill is-small ${item.pinned ? 'is-primary' : ''}`} aria-pressed={Boolean(item.pinned)} onClick={() => dispatchOps([{ op: 'update_item', id: item.id, pinned: !item.pinned }], { label: item.pinned ? t('取消置顶') : t('置顶'), silent: true })}>
        <Icon name="pin" size={13} />{item.pinned ? t('已置顶') : t('置顶')}
      </button>
      <div className="md-hero-tags">
        {tags.map(tag => (
          <span key={tag} className="md-tag-chip">
            #{tag}
            <button type="button" aria-label={t('移除标签 {tag}', { tag })} onClick={() => removeTag(tag)}>×</button>
          </span>
        ))}
        <input
          value={tagDraft}
          onChange={event => setTagDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); addTag() }
            if (event.key === 'Escape') setTagDraft('')
          }}
          onBlur={() => { if (tagDraft.trim()) addTag() }}
          placeholder={t('添加标签')}
          aria-label={t('添加标签')}
        />
      </div>
    </div>
  )
}

/** 主视觉：渐变底、大标题、数字，右边是视频封面和配图的拼贴。 */
function HeroTile({ item, onView, choices }) {
  const settings = useDesk(s => s.settings)
  const production = item.production
  const running = production?.status === 'running'
  const title = item.title || production?.title || ''
  const rawArticle = item.content ? item.body ?? '' : production?.article ?? ''
  const article = React.useMemo(() => stripManagedBundle(rawArticle), [rawArticle])
  const words = textLength(article)
  const shots = production?.shots ?? []
  const seconds = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  const images = production?.images ?? []
  const done = ['done', 'partial', 'interrupted'].includes(production?.status)
  const pictures = [production?.cover, ...images].filter(a => a?.src).length
  const showFigures = (settings?.imageReady && production?.withImages !== false) || images.some(a => a?.src)
  const [saving, setSaving] = React.useState(false)
  const copyText = `# ${title}\n\n${article}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText)
      toast(t('正文已复制'))
    } catch {
      toast(t('复制失败，请手动选中复制'), { error: true })
    }
  }
  const copyAndPublish = async () => {
    if (!item.platform) {
      toast(t('请先选择目标平台'), { error: true })
      return
    }
    try {
      await navigator.clipboard.writeText(copyText)
    } catch {
      toast(t('复制失败，请手动选中复制'), { error: true })
      return
    }
    const url = PLATFORM_URL[item.platform]
    if (!url) {
      toast(t('正文已复制；该平台暂无直达发布页，请手动打开'))
      return
    }
    window.open(url, '_blank', 'noopener,noreferrer')
    toast(t('正文已复制，已打开{platform}发布页', { platform: t(item.platform) }))
  }
  const save = async () => {
    setSaving(true)
    try { await saveProduced(item.id) } finally { setSaving(false) }
  }
  const again = () => setDesk({
    dialog: {
      title: t('重新成稿'),
      submitLabel: t('重新生成'),
      initial: { withImages: choices.withImages },
      fields: [{ name: 'note', label: t('现在的文章、封面和分镜会被替换，也会再消耗一次模型额度。'), type: 'hidden' },
        { name: 'withImages', label: t('同时生成封面、配图和分镜图'), type: 'checkbox' }],
      onSubmit: values => runProduce(item.id, { ...choices, withImages: values.withImages }),
    },
  })
  const coverText = production?.coverText || item.title || production?.title || ''
  const figures = images
  return (
    <section className={`md-tile md-tile-hero ${running ? 'is-running' : ''}`}>
      <div className="md-hero-copy">
        <AutoText className={`md-hero-title ${production ? '' : 'is-idle'}`} label={t('标题')} value={title} content={item.content} disabled={!done} onCommit={(next, version) => dispatchOps([{ op: 'update_production', id: item.id, title: next }], { label: t('修改标题'), silent: true, expectedContent: version ? { [item.id]: version } : {} })} />
        <div className="md-hero-stats">
          {words ? <Stat icon="pen" value={words} unit={t('字', { s: plural(words, '', 's') })} /> : null}
          {shots.length ? <Stat icon="film" value={shots.length} unit={t('镜', { s: plural(shots.length, '', 's') })} /> : null}
          {seconds ? <Stat icon="clock" value={seconds} unit={t('秒')} /> : null}
          {pictures ? <Stat icon="image" value={pictures} unit={t('张图', { s: plural(pictures, '', 's') })} /> : null}
        </div>
        <HeroMeta item={item} />
        {done ? (
          <div className="md-hero-actions">
            <button type="button" className="md-pill is-primary" onClick={copy} disabled={typeof article !== 'string'}><Icon name="copy" size={14} />{t('复制正文')}</button>
            <button type="button" className="md-pill" onClick={copyAndPublish}><Icon name="upRight" size={14} />{t('复制并去发布')}</button>
            <button type="button" className="md-pill" onClick={save} disabled={saving}><Icon name="save" size={14} />{saving ? t('保存中…') : t('保存')}</button>
            <button type="button" className="md-pill" onClick={() => downloadCover({ src: production?.cover?.src, text: coverText }, item.title || production?.title || t('视频封面')).catch(err => toast(err.message, { error: true }))}><Icon name="image" size={14} />{t('下载封面')}</button>
            <label className="md-pill md-date-pill">
              <Icon name="calendar" size={14} />{item.scheduledAt ? fmtWhen(item.scheduledAt) : t('排期')}
              <input type="datetime-local" aria-label={t('排期')} value={toLocalInput(item.scheduledAt)} onClick={(event) => { try { event.currentTarget.showPicker() } catch { /* 不支持时用原生交互 */ } }} onChange={(event) => {
                const raw = event.target.value
                if (!raw) {
                  dispatchOps([{ op: 'schedule_item', id: item.id, scheduledAt: null }], { label: t('修改排期'), silent: true })
                  return
                }
                const date = new Date(raw)
                if (Number.isNaN(date.getTime())) {
                  toast(t('排期时间无效'), { error: true })
                  return
                }
                dispatchOps([{ op: 'schedule_item', id: item.id, scheduledAt: date.toISOString() }], { label: t('修改排期'), silent: true })
              }} />
            </label>
          </div>
        ) : null}
      </div>
      <div className={`md-collage-wrap ${showFigures && figures.length > 2 ? 'has-extra' : ''}`}>
        <div className="md-collage">
          <div className="md-collage-main"><Poster production={production} item={item} onOpen={() => onView('cover')} onRetry={settings?.imageReady && ['done', 'partial', 'interrupted'].includes(production?.status) && production.cover ? () => regenAsset(item.id, 'cover') : undefined} /></div>
          {showFigures ? figures.slice(0, 2).map((image, i) => <div key={i} className={`md-collage-side is-${i}`}><Plate asset={image} alt={image?.caption ?? t('配图 {n}', { n: i + 1 })} onOpen={image?.src ? () => onView(`image:${i}`) : undefined} onRetry={image && settings?.imageReady && ['done', 'partial', 'interrupted'].includes(production?.status) ? () => regenAsset(item.id, `image:${i}`) : undefined} /></div>) : null}
        </div>
        {showFigures && figures.length > 2 ? (
          <div className="md-collage-extra" aria-label={t('更多配图')}>
            {figures.slice(2).map((image, offset) => {
              const i = offset + 2
              return (
                <div key={i} className="md-collage-thumb">
                  <Plate asset={image} alt={image?.caption ?? t('配图 {n}', { n: i + 1 })} onOpen={image?.src ? () => onView(`image:${i}`) : undefined} onRetry={image && settings?.imageReady && ['done', 'partial', 'interrupted'].includes(production?.status) ? () => regenAsset(item.id, `image:${i}`) : undefined} />
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
      <div className="md-hero-corner">
        {production?.savedAt ? <IconButton icon="folder" label={t('打开保存的文件夹')} onClick={() => revealSaved(item.id)} /> : null}
        {done ? <IconButton icon="refresh" label={t('重新成稿')} onClick={again} /> : null}
        <IconButton icon="gear" label={t('设置')} onClick={() => setDesk({ settingsOpen: true })} />
        <IconButton icon="trash" label={t('从工作台移除（保留 Wiki 文件）')} onClick={() => confirmAction({
          title: t('删除作品'),
          message: t('确定删除《{title}》？会从工作台移除这条内容并保留 Wiki 文件。', { title: item.title }),
          onConfirm: async () => {
            await dispatchOps([{ op: 'delete_item', id: item.id }], { label: t('删除《{title}》', { title: item.title.slice(0, 10) }), throwOnError: true })
            closeItem()
          },
        })} />
      </div>
    </section>
  )
}

/** 把配图插回文章：优先放到对应小标题那一节的末尾。 */
function ArticleBody({ production, text, onView, proseClass = 'md-prose' }) {
  const clean = React.useMemo(() => stripManagedBundle(text), [text])
  const sections = React.useMemo(() => clean.split(/\n(?=##\s)/).map(part => ({ text: part, heading: /^##\s+(.+)/.exec(part)?.[1]?.trim() ?? '' })), [clean])
  const images = production?.images ?? []
  const placed = React.useMemo(() => {
    const map = new Map()
    images.forEach((image, i) => {
      if (!image.src) return
      let at = sections.findIndex(s => image.anchor && s.heading === image.anchor)
      if (at < 0) at = Math.min(sections.length - 1, Math.round(((i + 1) * sections.length) / (images.length + 1)))
      if (!map.has(at)) map.set(at, [])
      map.get(at).push({ image, i })
    })
    return map
  }, [images, sections])
  return (
    <div className="md-article">
      {sections.map((section, index) => (
        <React.Fragment key={index}>
          {/* renderMarkdown 会先转义，模型输出里的 HTML 不会执行 */}
          <div className={proseClass} dangerouslySetInnerHTML={{ __html: renderMarkdown(section.text) }} />
          {(placed.get(index) ?? []).map(({ image, i }) => (
            <figure key={i} className="md-article-figure">
              <Plate asset={image} alt={image.caption} onOpen={() => onView(`image:${i}`)} />
              {image.caption ? <figcaption>{image.caption}</figcaption> : null}
            </figure>
          ))}
        </React.Fragment>
      ))}
    </div>
  )
}

function ArticleTile({ item, open, onToggle, onView, tileRef }) {
  const production = item.production
  const running = production?.status === 'running'
  const done = ['done', 'partial', 'interrupted'].includes(production?.status)
  const content = item.content
  const ready = !content || content.status === 'ready'
  const scroller = React.useRef(null)
  const [editor, setEditor] = React.useState(null)
  const [saving, setSaving] = React.useState(false)
  const [saveError, setSaveError] = React.useState(null)
  const [picked, setPicked] = React.useState(null)
  const article = content ? item.body ?? '' : production?.article ?? ''
  const cleanArticle = React.useMemo(() => stripManagedBundle(article), [article])
  const displayTitle = item.title || production?.title || ''
  // 如果正文首行恰好重复了与标题一致的一级标题，仅在展示时去重，不改动文件字节
  const renderedArticle = React.useMemo(() => {
    if (!cleanArticle) return ''
    const match = /^\s*#\s+(.+?)\r?\n+/.exec(cleanArticle)
    if (match && match[1].trim() === displayTitle.trim()) return cleanArticle.slice(match[0].length)
    return cleanArticle
  }, [cleanArticle, displayTitle])
  const editorWords = React.useMemo(() => (editor ? textLength(stripManagedBundle(editor.text)) : 0), [editor])
  const changed = editor?.version && content && (editor.version.revision !== content.revision || editor.version.sha256 !== content.sha256)
  // 写完之后回到开头，从第一句读起
  React.useEffect(() => {
    if (article && scroller.current) scroller.current.scrollTop = 0
  }, [Boolean(article)]) // eslint-disable-line react-hooks/exhaustive-deps
  const reload = () => readWork(item.id).catch(err => toast(err.message, { error: true }))
  const beginEdit = () => {
    setEditor({ text: article, before: article, version: content ? { revision: content.revision, sha256: content.sha256 } : null })
    setSaveError(null)
    setPicked(null)
  }
  const cancelEdit = () => {
    setEditor(null)
    setSaveError(null)
    reload()
  }
  const save = async () => {
    if (!editor || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      if (editor.text !== editor.before) await dispatchOps([content
        ? { op: 'update_item', id: item.id, body: editor.text }
        : { op: 'update_production', id: item.id, article: editor.text }], {
        label: content ? t('修改正文') : t('修改文章'),
        expectedContent: editor.version ? { [item.id]: editor.version } : {}, throwOnError: true,
      })
      setEditor(null)
    } catch (err) {
      setSaveError(err.message)
    } finally { setSaving(false) }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`# ${displayTitle}\n\n${cleanArticle}`)
      toast(content ? t('正文已复制') : t('脚本已复制'))
    } catch {
      toast(t('复制失败，请手动选中复制'), { error: true })
    }
  }
  const fileDialog = () => openWorkFileDialog(item)
  const languages = content ? [content.language, ...Object.keys(item.otherLang ?? {}).filter(language => language !== content.language && item.otherLang[language]?.content)] : []
  // 选中一段，交给助手改
  const onMouseUp = () => {
    const selection = window.getSelection()
    const value = selection?.toString().trim()
    if (!value || value.length < 4 || !article || !scroller.current?.contains(selection.anchorNode)) {
      setPicked(null)
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    const box = tileRef.current.getBoundingClientRect()
    setPicked({ text: value, version: item.content, x: Math.max(70, Math.min(rect.left - box.left + rect.width / 2, box.width - 70)), y: rect.top - box.top })
  }
  return (
    <>
      <header className="md-tile-head">
        <h2>{content ? t('正文') : t('脚本')}</h2>
        {editor ? <span className="md-tile-meta">{t('{n} 字', { n: editorWords, s: plural(editorWords, '', 's') })}</span> : null}
        <span className="md-grow" />
        {content && ready ? <IconButton icon="spark" label={t('从本次修改提炼规则')} disabled={saving || Boolean(editor) || running} onClick={() => openWorkReviewDialog(item)} /> : null}
        <IconButton icon="link" label={content ? t('重新关联作品文件') : t('登记作品文件')} disabled={saving} onClick={fileDialog} />
        {content ? <IconButton icon="refresh" label={t('重新读取正文')} disabled={saving || Boolean(editor)} onClick={reload} /> : null}
        {editor ? (
          <>
            <IconButton icon="close" label={t('取消修改并重新读取')} disabled={saving} onClick={cancelEdit} />
            <button type="button" className="md-btn is-small" title={t('保存（⌘S / Ctrl+S）')} disabled={saving} onClick={save}><Icon name="check" size={13} />{saving ? t('保存中…') : t('保存')}</button>
          </>
        ) : ready && (content || article) ? (
          <>
            <IconButton icon="edit" label={t('直接修改')} onClick={beginEdit} />
            {!done ? <IconButton icon="copy" label={content ? t('复制正文') : t('复制脚本')} onClick={copy} /> : null}
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大阅读')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      {content ? <div className="md-note-reference"><span title={content.notesRoot}>{content.relativePath}</span><span>{t('保存在 Wiki')}</span>
        {languages.length > 1 ? <select aria-label={t('作品语言')} value={content.language} disabled={saving || Boolean(editor) || running || !ready} onChange={async event => {
          setSaving(true)
          try { await selectWorkLanguage(item.id, event.target.value, content) } catch (error) { toast(error.message, { error: true }) }
          finally { setSaving(false) }
        }}>
          {languages.map(language => <option key={language} value={language}>{t(language === 'zh' ? '中文' : language === 'en' ? '英文' : '未知语言（und）')}</option>)}
        </select> : null}
      </div> : null}
      {content && !ready ? <div className="md-note-status" role="alert"><p className="md-setup-note is-error">{content.error}</p>
        {['pending', 'conflict'].includes(content.status) ? <button type="button" className="md-link-btn" onClick={() => setDesk({ notesRecovery: true })}>{t('核对保留版本或重试保存')}</button>
          : <button type="button" className="md-link-btn" onClick={fileDialog}>{t('重新关联作品文件')}</button>}
      </div> : null}
      {saveError || changed ? <div className="md-note-status" role="alert"><p className="md-setup-note is-error">{saveError || t('作品已有新版本，当前修改仍保留。请取消修改并重新读取')}</p>
        {saveError ? <button type="button" className="md-link-btn" onClick={() => setDesk({ notesRecovery: true })}>{t('核对保留版本或重试保存')}</button> : null}
      </div> : null}
      {editor ? (
        <textarea
          className="md-article-edit"
          aria-label={content ? t('正文') : t('脚本')}
          value={editor.text}
          disabled={saving}
          onChange={e => setEditor(current => ({ ...current, text: e.target.value }))}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
              event.preventDefault()
              save()
            }
          }}
        />
      ) : article ? (
        <div className="md-article-scroll" ref={scroller} onMouseUp={onMouseUp} onScroll={() => setPicked(null)}>
          <h1 className="md-article-title">{displayTitle}</h1>
          <ArticleBody production={production} text={renderedArticle} onView={onView} proseClass={`md-prose is-${production?.format === 'article' ? 'article' : 'script'}`} />
        </div>
      ) : content ? ready && <p className="md-note-status md-muted">{t('正文为空，点击直接修改开始写作')}</p> : (
        <div className={`md-skeleton ${running ? '' : 'is-still'}`} aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <i key={i} />)}</div>
      )}
      <ManuscriptDetails item={item} />
      {production?.ruleChecks?.length ? <details className="md-rule-evidence md-note-status">
        <summary>{t('生成时的规则自检：{n} 条', { n: production.ruleChecks.length })}</summary>
        {production.ruleChecks.map(check => <p key={check.id}>{t(check.status === 'pass' ? '符合：{reason}' : '不适用：{reason}', { reason: check.reason })}</p>)}
        <p>{t('自检由生成助手提供，后续改稿请重新核对')}</p>
      </details> : null}
      {picked ? (
        <button type="button" className="md-pick" style={{ left: picked.x, top: picked.y }} onMouseDown={e => e.preventDefault()} onClick={() => {
          askAbout(t('这段'), picked.text, picked.version)
          setPicked(null)
          window.getSelection()?.removeAllRanges()
        }}><Icon name="chat" size={12} />{t('让助手改这段')}</button>
      ) : null}
    </>
  )
}

function ShotsTile({ item, count, open, onToggle, onView }) {
  const imageReady = useDesk(s => s.settings?.imageReady)
  const shots = item.production?.shots ?? []
  const cells = shots.length ? shots : Array.from({ length: count }, (_, i) => ({ no: i + 1, visual: '', status: item.production?.status === 'running' ? 'pending' : 'idle' }))
  const copy = async () => {
    const table = shots.map((s, i) => t('{no}. {shot}｜{sec} 秒\n画面：{visual}\n口播：{voice}', { no: i + 1, shot: t(s.shot), sec: s.seconds, visual: s.visual, voice: s.voice })).join('\n\n')
    await navigator.clipboard.writeText(table)
    toast(t('分镜脚本已复制'))
  }
  const total = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  return (
    <>
      <header className="md-tile-head">
        <h2>{t('分镜头脚本')}</h2>
        {total ? <span className="md-tile-meta">{t('约 {n} 秒', { n: total })}</span> : null}
        <span className="md-grow" />
        {shots.length ? (
          <>
            <IconButton icon="copy" label={t('复制分镜脚本')} onClick={copy} />
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      <div className="md-shots" style={{ '--rows2': Math.ceil(cells.length / 2), '--rows3': Math.ceil(cells.length / 3) }}>
        {cells.map((shot, index) => (
          <figure key={index} className="md-shot">
            <Plate asset={shot} paper alt={shot.visual} mark={String(shot.no ?? index + 1).padStart(2, '0')} onOpen={shot.src ? () => onView(`shot:${index}`) : undefined} onRetry={imageReady && ['done', 'partial', 'interrupted'].includes(item.production?.status) && shot.prompt !== undefined ? () => regenAsset(item.id, `shot:${index}`) : undefined} />
            <figcaption>
              <span className="md-shot-meta"><b>{String(shot.no ?? index + 1).padStart(2, '0')}</b>{shot.shot ? ` ${t(shot.shot)} · ${t('{n} 秒', { n: shot.seconds })}` : ''}</span>
              <p>{shot.voice || shot.visual}</p>
            </figcaption>
          </figure>
        ))}
      </div>
    </>
  )
}

function assetList(production) {
  return [
    ...(production?.cover?.src || production?.cover ? [{ target: 'cover', asset: production.cover, label: t('视频封面') }] : []),
    ...(production?.images ?? []).map((asset, i) => ({ target: `image:${i}`, asset, label: t('配图 {n}', { n: i + 1 }), note: asset.caption })),
    ...(production?.shots ?? []).map((asset, i) => ({ target: `shot:${i}`, asset, label: t('第 {n} 镜', { n: i + 1 }), note: [asset.visual, asset.voice].filter(Boolean).join(' · '), paper: true })),
  ]
}

/** 查看大图：左右键切换，可以重画、下载，或者让助手改。 */
function Viewer({ item, target, onChange, onClose }) {
  const imageReady = useDesk(s => s.settings?.imageReady)
  const list = assetList(item.production).filter(row => row.asset?.src || isBusy(row.asset))
  const index = Math.max(0, list.findIndex(row => row.target === target))
  const current = list[index]
  const ref = React.useRef(null)
  React.useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
      if (event.key === 'ArrowRight' && list[index + 1]) onChange(list[index + 1].target)
      if (event.key === 'ArrowLeft' && list[index - 1]) onChange(list[index - 1].target)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [index, list, onChange, onClose])
  React.useLayoutEffect(() => {
    if (reducedMotion()) return
    ref.current?.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: SPRING_SNAP.duration, easing: SPRING_SNAP.easing })
  }, [])
  if (!current) return null
  return (
    <div className="md-viewer" role="dialog" aria-label={current.label} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="md-viewer-card" ref={ref}>
        <div className={`md-viewer-image ${current.paper ? 'is-paper' : ''}`}>
          {current.asset.src ? <img key={current.asset.src} src={current.asset.src} alt={current.label} /> : null}
          {isBusy(current.asset) ? <span className="md-viewer-busy"><span className="md-shimmer">{t('正在重画…')}</span></span> : null}
        </div>
        <footer>
          <div className="md-viewer-text"><b>{current.label}</b>{current.note ? <span>{current.note}</span> : null}</div>
          <IconButton icon="chevL" label={t('上一张')} disabled={!list[index - 1]} onClick={() => list[index - 1] && onChange(list[index - 1].target)} />
          <IconButton icon="chevR" label={t('下一张')} disabled={!list[index + 1]} onClick={() => list[index + 1] && onChange(list[index + 1].target)} />
          <button type="button" className="md-pill" onClick={() => { askAbout(current.label); onClose() }}><Icon name="chat" size={13} />{t('让助手改')}</button>
          {imageReady ? <button type="button" className="md-pill" disabled={isBusy(current.asset)} onClick={() => regenAsset(item.id, current.target)}><Icon name="refresh" size={13} />{t('重画')}</button> : null}
          {current.asset.src ? <a className="md-pill" href={current.asset.src} download><Icon name="save" size={13} />{t('下载')}</a> : null}
          <IconButton icon="close" label={t('关闭')} onClick={onClose} />
        </footer>
      </div>
    </div>
  )
}

function Sheet({ item, choices }) {
  const settings = useDesk(s => s.settings)
  const [open, setOpen] = React.useState(null)
  const [viewing, setViewing] = React.useState(null)
  const bento = React.useRef(null)
  const tiles = React.useRef({})
  const articleRef = React.useRef(null)
  const origin = React.useRef(null)
  const closing = React.useRef(false)

  const expand = (name) => {
    const box = bento.current.getBoundingClientRect()
    const rect = tiles.current[name].getBoundingClientRect()
    origin.current = { left: `${rect.left - box.left}px`, top: `${rect.top - box.top}px`, width: `${rect.width}px`, height: `${rect.height}px` }
    setOpen(name)
  }
  const collapse = React.useCallback(() => {
    setOpen((name) => {
      if (!name || closing.current) return name
      const el = tiles.current[name]
      if (reducedMotion() || !el || !origin.current) return null
      closing.current = true
      const box = bento.current.getBoundingClientRect()
      const animation = el.animate([{ left: '0px', top: '0px', width: `${box.width}px`, height: `${box.height}px` }, origin.current], { duration: SPRING_SNAP.duration, easing: SPRING_SNAP.easing, fill: 'forwards' })
      animation.onfinish = () => {
        closing.current = false
        animation.cancel()
        setOpen(null)
      }
      return name
    })
  }, [])
  const toggle = name => (open === name ? collapse() : expand(name))

  // 格子从原位放大到铺满
  React.useLayoutEffect(() => {
    if (!open || reducedMotion()) return
    const box = bento.current.getBoundingClientRect()
    tiles.current[open]?.animate([origin.current, { left: '0px', top: '0px', width: `${box.width}px`, height: `${box.height}px` }], { duration: SPRING_SOFT.duration, easing: SPRING_SOFT.easing })
  }, [open])

  React.useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' && !viewing) {
        event.preventDefault()
        collapse()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, viewing, collapse])

  const tile = name => ({
    ref: (el) => {
      tiles.current[name] = el
      if (name === 'article') articleRef.current = el
    },
    className: `md-tile md-tile-${name} ${open === name ? 'is-open' : ''}`,
  })
  return (
    <div className="md-sheet">
      <div className={`md-bento ${item.production?.shots?.length ? '' : 'without-shots'} ${open ? 'has-open' : ''}`} ref={bento}>
        <HeroTile item={item} onView={setViewing} choices={choices} />
        <section {...tile('article')}>
          <ArticleTile item={item} open={open === 'article'} onToggle={() => toggle('article')} onView={setViewing} tileRef={articleRef} />
        </section>
        {item.production?.shots?.length ? <section {...tile('shots')}>
          <ShotsTile item={item} count={item.production.shots.length} open={open === 'shots'} onToggle={() => toggle('shots')} onView={setViewing} />
        </section> : null}
      </div>
      {viewing ? <Viewer item={item} target={viewing} onChange={setViewing} onClose={() => setViewing(null)} /> : null}
    </div>
  )
}

function ManuscriptDetails({ item }) {
  const items = useDesk(s => s.state.items)
  const [preview, setPreview] = React.useState(null)
  const [sourcePreview, setSourcePreview] = React.useState(null)
  const [blogData, setBlogData] = React.useState(null)
  const [pubUrl, setPubUrl] = React.useState(item.publishedUrl || '')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  React.useEffect(() => {
    setPubUrl(item.publishedUrl || '')
    setBlogData(null)
  }, [item.id, item.publishedUrl])
  const open = async version => {
    setBusy(true); setError(null)
    try { setPreview({ ...await manuscriptVersion(item.id, version), version }) }
    catch (cause) { setError(cause.message) } finally { setBusy(false) }
  }
  const restore = async () => {
    setBusy(true); setError(null)
    try { await manuscriptVersion(item.id, preview.version, true); setPreview(null) }
    catch (cause) { setError(cause.message) } finally { setBusy(false) }
  }
  const readSource = async (index, review = false) => {
    setError(null)
    try { setSourcePreview(await readWorkSource(item.id, index, review)) } catch (cause) { setError(cause.message) }
  }
  const bundleToWiki = async () => {
    setBusy(true); setError(null)
    try { await bundleWikiArtifact(item.id) } finally { setBusy(false) }
  }
  const loadBlogEntry = async () => {
    setBusy(true); setError(null)
    try { setBlogData(await fetchBlogPublicationEntry(item.id)) }
    catch (cause) { setError(cause.message) } finally { setBusy(false) }
  }
  const copyBlogJson = async () => {
    if (!blogData?.json) return
    try {
      await navigator.clipboard.writeText(blogData.json)
      toast(t('已复制博客选稿 JSON'))
    } catch {
      toast(t('复制失败，请手动选中复制'), { error: true })
    }
  }
  const savePublishedUrl = async (event) => {
    event.preventDefault()
    const parsed = normalizePublishedUrl(pubUrl)
    if (parsed.error) {
      toast(t('发布链接无效，请输入完整的 http:// 或 https:// 网址'), { error: true })
      return
    }
    setPubUrl(parsed.value || '')
    await dispatchOps([{ op: 'update_item', id: item.id, publishedUrl: parsed.value }], { label: t('保存发布链接') })
  }
  const safePublishedUrl = item.publishedUrl ? normalizePublishedUrl(item.publishedUrl).value ?? null : null
  const sources = (item.noteMetadata?.sources ?? item.production?.sources ?? []).map((source, index) => ({ source, index })).filter(({ source }) => source.title || source.label || source.reference || source.url)
  const media = [item.production?.cover, ...item.production?.images ?? [], ...item.production?.shots ?? []].filter(Boolean)
  const selected = media.filter(row => row.status !== 'skipped')
  const hasWikiOrMedia = sources.some(({ source }) => Boolean(source.reference)) || [item.production?.cover, ...(item.production?.images ?? [])].some(a => a?.status === 'done' && (a?.media?.id || a?.mediaId))
  return <div className="md-note-status">
    {item.production?.completionKey ? <p role="status">{t(hasManuscriptEdits(item) ? '改稿已保存' : '正文已完成')}{selected.length ? ` · ${t('图片完成 {done}/{total}', { done: selected.filter(row => row.status === 'done').length, total: selected.length })}` : ''}</p>
      : item.body && <p>{t('草稿已保存')}</p>}
    <div className="md-wiki-studio-groups">
      <div className="md-wiki-studio-group" role="group" aria-label={t('Wiki 协作')}>
        <span className="md-wiki-group-label">{t('Wiki 协作')}</span>
        <div className="md-wiki-studio-bar">
          <button type="button" className="md-btn is-small" onClick={() => setDesk({ wikiPicker: { mode: 'attach', workId: item.id } })}>
            <Icon name="book" size={13} />{t('关联 Wiki 页面')}
          </button>
          {item.content ? (
            <button type="button" className="md-btn is-small" disabled={busy || !hasWikiOrMedia} onClick={bundleToWiki}>
              {t('写入配图与关联')}
            </button>
          ) : null}
          {item.content ? (
            <button type="button" className="md-btn is-small" disabled={busy} onClick={() => setDesk({ wikiPromote: { workId: item.id } })}>
              {t('沉淀到 Wiki')}
            </button>
          ) : null}
        </div>
      </div>
      {item.content ? (
        <div className="md-wiki-studio-group" role="group" aria-label={t('发布与复盘')}>
          <span className="md-wiki-group-label">{t('发布与复盘')}</span>
          <div className="md-wiki-studio-bar">
            <button type="button" className="md-btn is-small" disabled={busy} onClick={() => openFeedbackDialog({ items, item })}>
              {t('记录反馈')}
            </button>
            <button type="button" className="md-btn is-small" disabled={busy} onClick={loadBlogEntry}>
              {t('博客选稿 JSON')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
    {item.content ? (
      <form className="md-wiki-pub-row" onSubmit={savePublishedUrl}>
        <input
          value={pubUrl}
          onChange={e => setPubUrl(e.target.value)}
          placeholder={t('发布链接（https://...，保存进作品元数据）')}
          aria-label={t('发布链接')}
        />
        <button type="submit" className="md-btn is-small" disabled={pubUrl.trim() === (item.publishedUrl || '')}>
          {t('保存链接')}
        </button>
        {safePublishedUrl ? <a className="md-link-btn md-nowrap" href={safePublishedUrl} target="_blank" rel="noreferrer">{t('打开')}</a> : null}
      </form>
    ) : null}
    {blogData ? (
      <details className="md-wiki-blog-box" open>
        <summary>
          <span>{t('博客选稿条目（publications.json）')}</span>
          <button type="button" className="md-link-btn" onClick={copyBlogJson}>{t('复制 JSON')}</button>
        </summary>
        {blogData.warnings?.length ? (
          <ul className="md-wiki-warnings">{blogData.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        ) : null}
        <textarea readOnly rows={8} value={blogData.json} aria-label={t('博客选稿 JSON')} />
      </details>
    ) : null}
    {sources.length ? <details><summary>{t('参考资料（{n}）', { n: sources.length })}</summary>{sources.map(({ source, index }) => <p key={index}>{source.title || source.label || source.url}<br />{source.reference ? <button type="button" className="md-link-btn" onClick={() => readSource(index)}>{t('查看 Wiki 来源')}</button> : null}{/^https?:\/\//.test(source.url ?? '') ? <> · <a href={source.url} target="_blank" rel="noreferrer">{t('原链接')}</a></> : null}{source.limitations ? <><br />{source.limitations}</> : null}</p>)}</details> : null}
    {item.reviewPath ? <button type="button" className="md-link-btn" onClick={() => readSource(null, true)}>{t('查看 Wiki 复盘')}</button> : null}
    {sourcePreview ? <details open><summary>{sourcePreview.path}</summary><textarea readOnly rows={8} aria-label={t('Wiki 来源正文')} value={sourcePreview.text} /></details> : null}
    {error ? <p role="alert">{error}</p> : null}
    {item.production?.aiVersion || item.previousVersion ? <details><summary>{t('稿件版本')}</summary>
      <p>{t('当前稿可直接编辑；恢复版本只替换正文')}</p>
      {item.production?.aiVersion ? <button type="button" className="md-btn is-small" disabled={busy} onClick={() => open('original')}>{t('查看本次 AI 原稿')}</button> : null}
      {item.previousVersion ? <button type="button" className="md-btn is-small" disabled={busy} onClick={() => open('previous')}>{t('查看重新成稿前的上一稿')}</button> : null}
      {preview ? <><textarea readOnly rows={8} aria-label={t('保留稿件')} value={preview.body} /><button type="button" className="md-btn is-small" disabled={busy || item.production?.status === 'running'} onClick={restore}>{t('用此版本替换当前正文')}</button></> : null}
    </details> : null}
  </div>
}

const DONE_SUGGESTIONS = ['标题再短一点', '语气轻松一点', '开场再抓人一点', '封面大字更有冲击力']

/**
 * Show the selected work and its persistent native Session entry.
 * @param {object} props - Native navigation supplied by the Desk's Slot injection.
 * @param {(sessionId: string) => void} props.openSession - Open the bound ordinary Session page.
 * @returns {React.ReactElement|null} Selected work, or null while none is open.
 */
export function Studio({ openSession, retainSession, SessionProvider, renderSlot, initializeDraft }) {
  const id = useDesk(s => s.focusId)
  const item = useDesk(s => s.state?.items.find(i => i.id === s.focusId))
  const origin = useDesk(s => s.sheetOrigin)
  const live = useDesk(s => s.live[s.focusId])
  const settings = useDesk(s => s.settings)
  const chatOpen = useDesk(s => s.studioDock)
  const ref = React.useRef(null)
  const production = item?.production
  const [selected, setSelected] = React.useState(null)
  const defaultFormat = useDesk(s => s.state?.draftFormat ?? 'script')
  const choices = selected?.workId === id ? selected : { format: production?.format ?? defaultFormat, withImages: production?.withImages ?? settings?.generateImages !== false }
  const choose = patch => {
    setSelected({ ...choices, ...patch, workId: id })
    if (patch.format) dispatchOps([{ op: 'set_format', format: patch.format }], { label: t('切换体裁'), silent: true })
  }
  const running = production?.status === 'running'
  const watching = running || [production?.cover, ...(production?.images ?? []), ...(production?.shots ?? [])].some(isBusy)

  React.useEffect(() => {
    if (id && watching) return watchProduction(id)
    return undefined
  }, [id, watching])

  // 从卡片的位置展开成整个工作区
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!id || !el || reducedMotion()) return
    if (origin) {
      const box = el.getBoundingClientRect()
      const inset = `inset(${origin.y - box.top}px ${box.right - origin.x - origin.w}px ${box.bottom - origin.y - origin.h}px ${origin.x - box.left}px round 20px)`
      el.animate([{ clipPath: inset }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: SPRING_SOFT.duration, easing: SPRING_SOFT.easing })
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' })
    }
    // 只在切换灵感时播放
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  React.useEffect(() => {
    if (!id) return undefined
    const onKey = (event) => {
      // 有格子放大或大图打开时，Esc 只收回它们
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.md-tile.is-open,.md-viewer') && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) closeItem()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id])

  // 打开的这条被删掉或撤销掉时，退回灵感墙，不留空白页
  React.useEffect(() => { if (id && !item) closeItem() }, [id, item])
  if (!item) return null
  return (
    <div className={`md-studio ${chatOpen ? 'chat-open' : ''}`} ref={ref} role="dialog" aria-label={t('灵感')}>
      <div className="md-studio-chat">
        <ChatPanel
          retainSession={retainSession} SessionProvider={SessionProvider} renderSlot={renderSlot} initializeDraft={initializeDraft}
          itemId={item.id}
          head={(
            <>
              <IconButton icon="chevL" label={t('返回灵感')} onClick={closeItem} />
              <h2 title={`${t('作品助手')} · ${item.title}`}>{t('作品助手')} · {item.title}</h2>
              <NativeSessionButton workId={item.id} openSession={openSession} />
            </>
          )}
          top={<IdeaCard item={item} live={live} settings={settings} choices={choices} onChoices={choose} />}
          suggestions={['done', 'partial', 'interrupted'].includes(production?.status) ? DONE_SUGGESTIONS.map(row => t(row)) : []}
          placeholder={running ? t('正在成稿，马上就好') : ['done', 'partial', 'interrupted'].includes(production?.status) ? t('想怎么改，直接说') : t('补充点想法，或者直接说要什么')}
          intro={false}
        />
      </div>
      {chatOpen ? <div className="md-studio-backdrop" aria-hidden="true" onClick={() => setDesk({ studioDock: false })} /> : null}
      <div className="md-studio-body">
        <header className="md-studio-bar">
          <button type="button" className="md-pill is-small" onClick={closeItem}>
            <Icon name="chevL" size={14} />{t('返回灵感')}
          </button>
          <span className="md-studio-bar-title" title={item.title}>{item.title}</span>
          <button type="button" className={`md-pill is-small ${chatOpen ? 'is-primary' : ''}`} aria-pressed={Boolean(chatOpen)} onClick={() => setDesk(s => ({ studioDock: !s.studioDock }))}>
            <Icon name="chat" size={14} />{chatOpen ? t('收起助手') : t('作品助手')}
          </button>
        </header>
        <Sheet key={item.id} item={item} choices={choices} />
      </div>
    </div>
  )
}
