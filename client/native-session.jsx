import React from 'react'
import { openNativeSession, report } from './desk.js'
import { t } from './i18n.js'
import { Icon, IconButton } from './ui.jsx'

/**
 * Navigate to DSH's ordinary Session page after Host publishes its durable association.
 * @param {object} props - Work identity and the injected native navigation callback.
 * @param {string|null} [props.workId] - Null opens the separate global assistant.
 * @param {(sessionId: string) => void} props.openSession - Native page navigation.
 * @param {boolean} [props.compact] - Render as a compact icon button for the top bar.
 * @returns {React.ReactElement} Full-screen assistant entry with pending and failure feedback.
 */
export function NativeSessionButton({ workId = null, openSession, compact = false }) {
  const [busy, setBusy] = React.useState(false)
  const open = async () => {
    setBusy(true)
    try {
      const association = await openNativeSession(workId)
      openSession(association.sessionId)
    } catch (error) {
      report(error)
    } finally {
      setBusy(false)
    }
  }
  const hint = workId
    ? t('在主对话页全屏打开当前作品助手（与侧栏同步同一对话）')
    : t('在主对话页全屏打开工作台助手（与侧栏同步同一对话）')
  if (compact) {
    return <IconButton icon="upRight" label={hint} disabled={busy} aria-busy={busy} onClick={open} />
  }
  return <button type="button" className="md-btn md-native-session" title={hint} aria-label={hint} disabled={busy} aria-busy={busy} onClick={open}><Icon name="upRight" size={14} /><span>{t('全屏对话')}</span></button>
}
