// dsh-media-desk 浏览器半片：侧栏入口 + main 全局面板。
import React from 'react'
import { createPortal } from 'react-dom'
import { HomeView } from './canvas.jsx'
import { ChatDock, NativeConversation } from './chat.jsx'
import { ContentView } from './content.jsx'
import { captureFiles, captureUrl, dispatchOps, loadDesk, watchDesk, setDesk, useDesk } from './desk.js'
import { InsightsView } from './insights.jsx'
import { StyleView } from './style.jsx'
import { ScheduleView } from './schedule.jsx'
import { NativeSessionButton } from './native-session.jsx'
import { NotesRecoveryDialog } from './notes.jsx'
import { SettingsDialog } from './settings.jsx'
import { Studio } from './studio.jsx'
import { WikiPickerDialog, WikiPromoteDialog } from './wiki.jsx'
import css from './styles.css'
import { lang, subscribeLang, t, useLang } from './i18n.js'
import { updateUrl, useVersionInfo } from './version.js'
import { Dialog, FormDialog, Icon, IconButton, Toast } from './ui.jsx'
import { noteParts } from './util.js'

const PANEL_ID = 'media-desk'
const STYLE_ID = 'media-desk-styles'
let styleInjected = false

/** 样式只在模块加载时向 <head> 注入一次，避免工作台每次渲染都重新解析整份 CSS。 */
function injectStyles() {
  if (styleInjected || typeof document === 'undefined') return
  styleInjected = true
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = css
  document.head.appendChild(style)
}
if (typeof document !== 'undefined') injectStyles()

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    if (this.state.error) {
      const message = this.state.error?.message || String(this.state.error)
      return (
        <div className="md-page">
          <p className="md-muted">{t('这里出了点问题：{error}', { error: message })}</p>
          <button type="button" className="md-btn" onClick={() => this.setState({ error: null })}>{t('重试')}</button>
        </div>
      )
    }
    return this.props.children
  }
}

// navKey：同一个中文在别处意思不同（单数的“灵感”“风格”），英文导航另查一条
const NAV = [
  { id: 'home', label: '灵感', navKey: '灵感（导航）' },
  { id: 'content', label: '内容' },
  { id: 'schedule', label: '排期' },
  { id: 'insights', label: '复盘' },
  { id: 'style', label: '风格', navKey: '风格（导航）' },
]

const VIEWS = { home: HomeView, content: ContentView, schedule: ScheduleView, insights: InsightsView, style: StyleView }

function CaptureDialog() {
  const capture = useDesk(s => s.capture)
  const [tab, setTab] = React.useState('text')
  const [text, setText] = React.useState('')
  const [url, setUrl] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const fileInput = React.useRef(null)
  React.useEffect(() => {
    if (!capture) return
    setTab(capture.tab ?? 'text')
    setText('')
    setUrl('')
  }, [capture])
  if (!capture) return null
  const close = () => setDesk({ capture: null })
  const save = async (event) => {
    event.preventDefault()
    setBusy(true)
    if (tab === 'link' && url.trim()) {
      const id = await captureUrl(url.trim())
      if (id) close()
    } else if (tab === 'quote' || tab === 'text') {
      const value = text.trim()
      if (value) {
        const parts = noteParts(value)
        await dispatchOps([{ op: 'add_item', kind: tab === 'quote' ? 'quote' : 'note', title: tab === 'quote' ? value : parts.title, body: tab === 'quote' ? '' : parts.body }], { label: t('记下灵感') })
        close()
      }
    }
    setBusy(false)
  }
  const tabs = [['text', t('笔记')], ['quote', t('金句')], ['link', t('链接')], ['file', t('图片/视频')]]
  return (
    <Dialog title={t('记下一个灵感')} onClose={close} width={480}>
      <div className="md-capture-tabs" role="tablist">
        {tabs.map(([id, label]) => <button type="button" role="tab" key={id} aria-selected={tab === id} className={tab === id ? 'is-on' : ''} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <form className="md-form" onSubmit={save}>
        {tab === 'link' ? (
          <label className="md-field">
            <span>{t('链接')}</span>
            <input type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://" />
            <small>{t('会自动读取页面的标题、简介和封面。')}</small>
          </label>
        ) : tab === 'file' ? (
          <button type="button" className="md-dropzone" onClick={() => fileInput.current?.click()}>
            <Icon name="upload" size={22} />
            <span>{t('选择图片或视频')}</span>
            <small>{t('也可以直接把文件拖到灵感墙上')}</small>
            <input ref={fileInput} type="file" hidden multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" onChange={async (e) => { const files = [...e.target.files]; close(); await captureFiles(files) }} />
          </button>
        ) : (
          <label className="md-field">
            <span>{tab === 'quote' ? t('这句话') : t('想法')}</span>
            <textarea rows={4} required value={text} onChange={e => setText(e.target.value)} placeholder={tab === 'quote' ? t('好的选题不是想出来的……') : t('想到什么就写什么，之后再让助手补全。')} />
          </label>
        )}
        {tab === 'file' ? null : (
          <div className="md-form-foot">
            <span style={{ flex: 1 }} />
            <button type="button" className="md-btn" onClick={close}>{t('取消')}</button>
            <button type="submit" className="md-btn is-primary" disabled={busy}>{busy ? t('保存中…') : t('放到灵感墙')}</button>
          </div>
        )}
      </form>
    </Dialog>
  )
}

function UpdateBadge() {
  const info = useVersionInfo()
  const href = updateUrl(info)
  if (!href) return null
  return (
    <a className="md-update" href={href} target="_blank" rel="noreferrer" title={t('新版本 {version} 已发布，点击查看更新说明', { version: info.latest })}>
      ↑ v{info.latest}
    </a>
  )
}

function SampleBadge() {
  const hasSample = useDesk(s => s.state.items.some(i => i.sample))
  if (!hasSample) return null
  return (
    <button type="button" className="md-sample" title={t('现在看到的内容都是示例，可以一键清空')} onClick={() => setDesk({
      dialog: {
        title: t('清空示例数据'),
        submitLabel: t('清空'),
        fields: [{ name: 'notice', type: 'hidden', label: t('会移除所有示例灵感、风格、规则与反馈数据，你自己的内容不会受影响。') }],
        onSubmit: () => dispatchOps([{ op: 'clear_samples' }], { label: t('清空示例数据') }),
      },
    })}>{t('示例数据 · 清空')}</button>
  )
}

function Desk({ openSession, retainSession, SessionProvider, renderSlot, initializeDraft }) {
  // 切换语言时整棵树重新渲染
  useLang()
  const ready = useDesk(s => Boolean(s.state))
  const error = useDesk(s => s.error)
  const syncError = useDesk(s => s.syncError)
  const view = useDesk(s => s.view)
  const focusId = useDesk(s => s.focusId)
  const dockOpen = useDesk(s => s.dockOpen)
  const rootRef = React.useRef(null)
  const [width, setWidth] = React.useState(1600)
  const narrow = width < 1020

  React.useEffect(() => {
    let alive = true
    let stop = null
    loadDesk().then(() => { if (alive) stop = watchDesk() })
    return () => { alive = false; stop?.() }
  }, [])
  // 窗口窄的时候对话栏会盖住内容，默认收起，需要时再打开
  React.useEffect(() => {
    if (narrow) setDesk({ dockOpen: false })
  }, [narrow])
  React.useEffect(() => {
    const el = rootRef.current
    if (!el) return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])


  // 工作区有自己的对话栏
  const focused = useDesk(s => Boolean(s.focusId))
  const showDock = dockOpen && !focused
  const Active = VIEWS[view] ?? HomeView
  return (
    <div className={`md-root ${narrow ? 'is-narrow' : ''} ${width < 780 ? 'is-compact' : ''} ${showDock ? 'has-dock' : ''}`} ref={rootRef}>
      <div className="md-ambient" aria-hidden="true"><i /><i /><i /></div>
      <div className="md-main">
        <header className="md-topbar" data-window-drag="">
          <nav className="md-nav" aria-label={t('工作台导航')}>
            {NAV.map(entry => (
              <button type="button" key={entry.id} className={view === entry.id ? 'is-on' : ''} aria-current={view === entry.id ? 'page' : undefined} onClick={() => setDesk({ view: entry.id, focusId: null })}>{entry.navKey && lang() === 'en' ? t(entry.navKey) : t(entry.label)}</button>
            ))}
          </nav>
          <span style={{ flex: 1 }} />
          {syncError ? <button type="button" className="md-sync-error" role="status" title={syncError} onClick={loadDesk}>{t('同步中断，显示的是上次数据')}</button> : null}
          {ready ? <SampleBadge /> : null}
          {ready ? <IconButton icon="book" label={t('从 Wiki 选题')} onClick={() => setDesk({ wikiPicker: { mode: 'create' } })} /> : null}
          {ready ? <IconButton icon="save" label={t('恢复保存与迁移')} onClick={() => setDesk({ notesRecovery: true })} /> : null}
          {ready ? <NativeSessionButton openSession={openSession} compact /> : null}
          {ready ? <UpdateBadge /> : null}
          <IconButton icon="gear" label={t('设置')} onClick={() => setDesk({ settingsOpen: true })} />
          {showDock ? null : <button type="button" className="md-open-dock" onClick={() => setDesk({ dockOpen: true })}><Icon name="chat" size={15} />{t('助手')}</button>}
        </header>
        <main className="md-content" key={view}>
          {error ? (
            <div className="md-page"><p className="md-muted">{t('工作台加载失败：{error}', { error })}</p><button type="button" className="md-btn" onClick={loadDesk}>{t('重试')}</button></div>
          ) : ready ? <ErrorBoundary resetKey={view}><Active /></ErrorBoundary> : <div className="md-loading"><span className="md-shimmer">{t('正在铺开灵感…')}</span></div>}
        </main>
        {ready ? (
          <ErrorBoundary resetKey={focusId}>
            <Studio openSession={openSession} retainSession={retainSession} SessionProvider={SessionProvider} renderSlot={renderSlot} initializeDraft={initializeDraft} />
          </ErrorBoundary>
        ) : null}
      </div>
      {ready && showDock ? <ChatDock openSession={openSession} retainSession={retainSession} SessionProvider={SessionProvider} renderSlot={renderSlot} initializeDraft={initializeDraft} /> : null}
      {ready ? <CaptureDialog /> : null}
      <FormDialog />
      {ready ? <NotesRecoveryDialog /> : null}
      {ready ? <WikiPickerDialog /> : null}
      {ready ? <WikiPromoteDialog /> : null}
      {ready ? <SettingsDialog /> : null}
      <Toast />
    </div>
  )
}

function PanelIcon({ size }) {
  return <Icon name="scatter" size={size} />
}

/** Native navigation is supplied by the mounted workspace UI service. */
export const inject = ['slots', 'uiWorkspace', 'sessions', 'conversation']

/**
 * Register Media Desk and inject a plain callback to open controller-owned Sessions.
 * @param {import('@deepseek-ai/cordis').Context & { uiWorkspace: import('@deepseek-ai/dsh-client-ui-workspace/client').UiWorkspace }} ctx - Client root services.
 * @returns {void}
 */
export function apply(ctx) {
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID,
    children: { 'media-desk.conversation': { kind: 'single', scope: 'session' } },
    inject: () => ({ openSession: sessionId => ctx.uiWorkspace.openSession(sessionId), retainSession: sessionId => ctx.sessions.retain(sessionId, { source: 'sidebarView' }), initializeDraft: (reference, prompt) => ctx.conversation.input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'append' }) }),
  }, Desk))
  ctx.slots.inject('media-desk.conversation', () => ctx.slots.register({ name: 'media-desk.conversation' }, NativeConversation))
  // 侧栏的名字只在注册时读一次，换语言时重新注册
  ctx.effect(() => {
    let release = null
    const mount = () => {
      release?.()
      release = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 5,
        label: () => t('自媒体工作台'),
      }, PanelIcon))
    }
    mount()
    const off = subscribeLang(mount)
    return () => { off(); release?.() }
  }, 'dsh-media-desk: sidebar entry')
  mountBetterSidebar(ctx)
}

/** Mount the optional sidebar through a slot-owned portal so native Session props remain available. */
function mountBetterSidebar(ctx) {
  ctx.inject(['betterSidebar'], inner => {
    const sidebar = inner.betterSidebar
    if (typeof sidebar?.registerTab !== 'function') return
    const targetRef = element => setDesk({ sidebarTarget: element })
    function SidebarTarget() { return <div className="md-sidebar-target" ref={targetRef} /> }
    function SidebarDesk(props) {
      const target = useDesk(state => state.sidebarTarget)
      const renderSlot = React.useCallback((key, owner) => props.renderSlot(
        key === 'media-desk.conversation' ? 'media-desk.sidebar.conversation' : key, owner), [props.renderSlot])
      return target ? createPortal(<Desk {...props} renderSlot={renderSlot} />, target) : null
    }
    inner.slots.inject('shell.overlay', () => inner.slots.register({
      name: 'shell.overlay', id: 'media-desk:sidebar',
      children: { 'media-desk.sidebar.conversation': { kind: 'single', scope: 'session' } },
      inject: () => ({ openSession: sessionId => inner.uiWorkspace.openSession(sessionId),
        retainSession: sessionId => inner.sessions.retain(sessionId, { source: 'sidebarView' }),
        initializeDraft: (reference, prompt) => inner.conversation.input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'append' }) }),
    }, SidebarDesk))
    inner.slots.inject('media-desk.sidebar.conversation', () => inner.slots.register({ name: 'media-desk.sidebar.conversation' }, NativeConversation))
    inner.effect(() => sidebar.registerTab({
      id: `${PANEL_ID}:workbench`, title: () => t('自媒体工作台'),
      description: () => t('灵感、内容、排期、复盘、风格'),
      icon: size => <PanelIcon size={size} />, order: 60, single: true, component: SidebarTarget,
    }), 'media-desk: better-sidebar tab')
    inner.effect(() => () => setDesk({ sidebarTarget: null }), 'media-desk: sidebar target')
  })
}
