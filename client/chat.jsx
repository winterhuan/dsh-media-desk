/** The official conversation factory renders tool cards, approval, questions and native input. */
import React from 'react'
import { openNativeSession, newNativeConversation, retryNativeSession, report, setDesk, toast, useDesk } from './desk.js'
import { t } from './i18n.js'
import { NativeSessionButton } from './native-session.jsx'
import { confirmAction, IconButton } from './ui.jsx'

/** Bind one ordinary Session reference for the visible work/global panel. */
export function ChatPanel({ itemId = null, head, top, suggestions = [], retainSession, SessionProvider, renderSlot, initializeDraft }) {
  const [binding, setBinding] = React.useState(null)
  const [error, setError] = React.useState(null)
  const referenceRef = React.useRef(null)
  const generation = React.useRef(0)
  const quote = useDesk(state => state.chatQuote)
  const [restarting, setRestarting] = React.useState(false)
  React.useEffect(() => {
    let alive = true
    const token = ++generation.current
    setError(null)
    setRestarting(false)
    openNativeSession(itemId).then(association => {
      if (!alive || generation.current !== token) return
      const reference = retainSession(association.sessionId)
      referenceRef.current = reference
      setBinding({ itemId, association, reference })
      setError(null)
    }).catch(error => { if (alive && generation.current === token) setError(error) })
    return () => { alive = false; generation.current++;  referenceRef.current?.release(); referenceRef.current = null }
  }, [itemId, retainSession])
  React.useEffect(() => {
    if (!quote || !binding || binding.itemId !== itemId || itemId === null) return
    const selection = quote.version ? `\n[Media Desk selection: ${JSON.stringify({ [itemId]: { revision: quote.version.revision, sha256: quote.version.sha256 } })}]` : ''
    const text = (quote.text ? `${quote.label}:\n${quote.text}` : quote.label) + selection
    const settle = (result) => {
      setDesk({ chatQuote: null })
      if (result !== 'applied') toast(t('引用内容未能填入输入框，请手动粘贴'), { error: true })
    }
    try {
      const result = initializeDraft(binding.reference, text)
      if (result && typeof result.then === 'function') {
        result.then(settle).catch((error) => { setDesk({ chatQuote: null }); report(error) })
      } else {
        settle(result)
      }
    } catch (error) {
      setDesk({ chatQuote: null })
      report(error)
    }
  }, [binding, quote, itemId, initializeDraft])
  const restart = async (retry = false) => {
    const token = ++generation.current
    setRestarting(true)
    try {
      const association = await (retry ? retryNativeSession(itemId) : newNativeConversation(itemId))
      if (generation.current !== token) return
      const reference = retainSession(association.sessionId)
      referenceRef.current?.release()
      referenceRef.current = reference
      setBinding({ itemId, association, reference })
      setError(null)
    } catch (error) {
      if (generation.current === token) {
        if (retry) setError(previous => Object.assign(error, { canRetry: previous?.canRetry }))
        report(error)
      }
    }
    finally { if (generation.current === token) setRestarting(false) }
  }
  const confirmNewConversation = () => confirmAction({
    title: t('开始新对话'),
    message: t('当前对话会保留在历史记录中，新对话不会继承上下文。'),
    confirmLabel: t('开始新对话'),
    onConfirm: () => restart(false),
  })
  return <div className="md-chat">
    <header className="md-dock-head">{head}<IconButton icon="refresh" label={t('开始新对话')} disabled={restarting} onClick={confirmNewConversation} /></header>
    {top}
    {suggestions?.length ? (
      <div className="md-chat-suggestions" aria-label={t('快捷建议')}>
        {suggestions.map(text => (
          <button
            type="button"
            key={text}
            className="md-wiki-chip"
            disabled={!binding || binding.itemId !== itemId}
            onClick={() => {
              if (!binding || binding.itemId !== itemId) return
              try {
                const result = initializeDraft(binding.reference, text)
                if (result && typeof result.then === 'function') result.catch(error => report(error))
                else if (result !== 'applied') toast(t('快捷建议未能填入输入框，请手动输入'), { error: true })
              } catch (error) {
                report(error)
              }
            }}
          >{text}</button>
        ))}
      </div>
    ) : null}
    {error ? <div role="status"><p className="md-msg-error">{error.message}</p>{error.canRetry ? <button type="button" className="md-btn is-small" disabled={restarting} onClick={() => restart(true)}>{t('重试建立关联')}</button> : null}{['association/preset-changed', 'association/workspace-changed'].includes(error.code) ? <button type="button" className="md-btn is-small" disabled={restarting} onClick={confirmNewConversation}>{t('开始新对话')}</button> : null}</div> : binding?.itemId === itemId ? <SessionProvider session={binding.reference}>{renderSlot('media-desk.conversation', {})}</SessionProvider> : <div className="md-loading" aria-busy="true" />}
  </div>
}

/** Render the native factory inside Media Desk's own strict Session slot. */
export function NativeConversation({ useSession, useConversation, renderFactorySlot }) {
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const settling = session.openState === 'loading' && !conversation.activeTargets.size
  return renderFactorySlot('conversation.content', { variant: 'embedded', phase: settling ? 'settling' : 'active', hero: false })
}

/** The global assistant has a Session separate from every work. */
export function ChatDock({ openSession, ...props }) {
  return <aside className="md-dock" aria-label={t('对话助手')}>
    <ChatPanel {...props} head={<><h2>{t('工作台助手')}</h2><span className="md-grow" />{openSession ? <NativeSessionButton openSession={openSession} /> : null}<IconButton icon="close" label={t('收起对话')} onClick={() => setDesk({ dockOpen: false })} /></>} />
  </aside>
}
