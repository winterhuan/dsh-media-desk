// 风格：按博主类型分板块的预设，加上从自己账号提炼的专属风格。选哪张，就按哪张写。
import React from 'react'
import { RuleEvidence } from './rules.jsx'
import { dispatchOps, exportSkills, extractStyle, learnSkills, loadDesk, setDesk, useDesk } from './desk.js'
import { lang, t, useLang } from './i18n.js'
import { confirmAction, Dialog, Icon, IconButton } from './ui.jsx'
import { STYLE_CATEGORIES, hash, styleIcon } from './util.js'

function AddStyleDialog({ initialTab, onClose }) {
  const [tab, setTab] = React.useState(initialTab)
  const [text, setText] = React.useState('')
  const [urls, setUrls] = React.useState('')
  const [name, setName] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    const ok = await extractStyle(tab === 'text' ? { text, name } : { urls: urls.split(/\s+/).filter(Boolean), name })
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Dialog title={t('添加我的风格')} onClose={onClose} width={520}>
      <div className="md-capture-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'text'} className={tab === 'text' ? 'is-on' : ''} onClick={() => setTab('text')}>{t('贴内容')}</button>
        <button type="button" role="tab" aria-selected={tab === 'url'} className={tab === 'url' ? 'is-on' : ''} onClick={() => setTab('url')}>{t('贴链接')}</button>
      </div>
      <form className="md-form" onSubmit={submit}>
        {tab === 'text' ? (
          <label className="md-field">
            <span>{t('内容')}</span>
            <textarea rows={8} required value={text} onChange={e => setText(e.target.value)} placeholder={t('贴几篇你写过的稿子，越多越准。')} />
          </label>
        ) : (
          <label className="md-field">
            <span>{t('链接')}</span>
            <textarea rows={4} required value={urls} onChange={e => setUrls(e.target.value)} placeholder={t('你自己发过的内容链接\n一行一个，最多 5 个')} />
            <small>{t('公开页面无法读取时，请粘贴你选定的样文')}</small>
          </label>
        )}
        <label className="md-field">
          <span>{t('名字（可选）')}</span>
          <input value={name} onChange={e => setName(e.target.value)} placeholder={t('比如我的口播风格')} />
        </label>
        <div className="md-form-foot">
          <span style={{ flex: 1 }} />
          <button type="button" className="md-btn" onClick={onClose}>{t('取消')}</button>
          <button type="submit" className="md-btn is-primary" disabled={busy}>{busy ? <span className="md-shimmer">{t('正在提炼…')}</span> : t('提炼风格')}</button>
        </div>
      </form>
    </Dialog>
  )
}

function editStyle(style) {
  const sep = lang() === 'en' ? ', ' : '、'
  setDesk({
    dialog: {
      title: t('编辑风格'),
      initial: { ...style, icon: styleIcon(style), words: (style.words ?? []).join(sep), avoid: (style.avoid ?? []).join(sep) },
      fields: [
        { name: 'name', label: t('名字'), required: true },
        { name: 'icon', label: t('图标'), hint: t('一个 emoji') },
        { name: 'summary', label: t('一句话概括'), type: 'textarea', rows: 2 },
        { name: 'tone', label: t('语气'), type: 'textarea', rows: 2 },
        { name: 'sentences', label: t('句式'), type: 'textarea', rows: 2 },
        { name: 'opening', label: t('开头'), type: 'textarea', rows: 2 },
        { name: 'structure', label: t('结构'), type: 'textarea', rows: 2 },
        { name: 'words', label: t('常用词'), hint: t('用顿号分隔') },
        { name: 'avoid', label: t('绝不要'), hint: t('用顿号分隔') },
      ],
      onSubmit: (values) => {
        const list = value => String(value ?? '').split(/[、,，]/).map(v => v.trim()).filter(Boolean)
        dispatchOps([{ op: 'update_style', id: style.id, name: values.name, icon: values.icon ?? '', summary: values.summary ?? '', tone: values.tone ?? '', sentences: values.sentences ?? '', opening: values.opening ?? '', structure: values.structure ?? '', words: list(values.words), avoid: list(values.avoid) }], { label: t('修改风格') })
      },
      onDelete: style.preset ? undefined : () => confirmAction({
        title: t('删除风格'),
        message: t('确定删除风格「{name}」？此操作不可撤销。', { name: style.name }),
        onConfirm: () => dispatchOps([{ op: 'delete_style', id: style.id }], { label: t('删除风格「{name}」', { name: style.name }), throwOnError: true }),
      }),
    },
  })
}

function StyleCard({ style, active }) {
  return (
    <article className={`md-style ${active ? 'is-active' : ''}`}>
      <header>
        <span className={`md-style-icon tone-${hash(style.id) % 6}`} aria-hidden="true">{styleIcon(style)}</span>
        <div>
          <strong>{style.name}</strong>
          <small>{active ? t('默认风格') : style.preset ? t(style.category) : style.source ?? t('手动')}</small>
        </div>
        <span className="md-grow" />
        <IconButton icon="edit" label={t('编辑「{name}」', { name: style.name })} onClick={() => editStyle(style)} />
      </header>
      {style.summary ? <p className="md-style-summary">{style.summary}</p> : null}
      {style.sources?.length ? <details><summary>{t('样文来源')}</summary>{style.sources.map((source, index) => <p key={index}>{source.title}<br /><small>{source.reference} · {source.date}</small>{source.limitations ? <><br />{source.limitations}</> : null}</p>)}</details> : null}
      {style.samples?.[0] ? <blockquote>{style.samples[0]}</blockquote> : null}
      <footer>
        <button type="button" className={`md-pill is-small ${active ? '' : 'is-primary'}`} onClick={() => dispatchOps([{ op: 'set_style', id: active ? null : style.id }], { label: t('切换风格'), silent: true })}>{active ? t('取消默认') : t('设为默认风格')}</button>
      </footer>
    </article>
  )
}

export function StyleView() {
  useLang()
  const styles = useDesk(s => s.state.styles ?? [])
  const wikiSkills = useDesk(s => s.wikiSkills ?? [])
  const activeId = useDesk(s => s.state.activeStyleId)
  const skills = useDesk(s => s.state.skills)
  const ruleFileIssues = useDesk(s => s.state.ruleFileIssues) ?? []
  const [adding, setAdding] = React.useState(null)
  const [category, setCategory] = React.useState('全部')
  const activeWikiSkill = wikiSkills.find(row => row.id === activeId || `skill:${row.skillName}` === activeId)
  const active = styles.find(row => row.id === activeId)
  const mine = styles.filter(row => !row.preset)
  const presets = styles.filter(row => row.preset)
  const categories = STYLE_CATEGORIES.filter(name => presets.some(row => row.category === name))
  const shown = category === '全部' ? categories : categories.filter(name => name === category)
  const proposed = skills.filter(s => s.status === 'proposed')
  const rules = skills.filter(s => s.status !== 'proposed')
  const rule = skill => (
    <li key={skill.id} className="md-rule">
      <div>
        <strong>{skill.name}</strong>
        <p>{skill.rule}</p>
        {skill.content && skill.content.status !== 'ready' ? <p className="md-setup-note is-error" role="alert">{skill.content.error}</p> : null}
        <RuleEvidence skill={skill} skills={skills} />
      </div>
      {skill.status === 'proposed'
        ? <button type="button" className="md-pill is-small is-primary" disabled={Boolean(skill.content && skill.content.status !== 'ready')} onClick={() => dispatchOps([{ op: 'update_skill', id: skill.id, status: 'active' }], { label: t('启用规则「{name}」', { name: skill.name }), silent: true })}>{t('启用')}</button>
        : <button type="button" className="md-pill is-small" onClick={() => dispatchOps([{ op: 'update_skill', id: skill.id, status: 'proposed' }], { label: t('停用规则「{name}」', { name: skill.name }), silent: true })}>{t('停用')}</button>}
      <IconButton icon="trash" label={t('删除规则「{name}」', { name: skill.name })} onClick={() => confirmAction({
        title: t('删除规则'),
        message: t('确定删除规则「{name}」？', { name: skill.name }),
        onConfirm: () => dispatchOps([{ op: 'delete_skill', id: skill.id }], { label: t('删除规则「{name}」', { name: skill.name }), throwOnError: true }),
      })} />
    </li>
  )
  return (
    <div className="md-board-page">
      <div className="md-style-page">
        <section className="md-tile md-i-hero md-style-hero">
          <div className="md-hero-copy">
            <h1 className="md-i-line">
              {activeWikiSkill
                ? <>{t('现在按')} <span className="md-inline-emoji" aria-hidden="true">📚</span> <b>{activeWikiSkill.name}</b> {t('的风格写。')}</>
                : active ? <>{t('现在按')} <span className="md-inline-emoji" aria-hidden="true">{styleIcon(active)}</span> <b>{active.name}</b> {t('的风格写。')}</> : <>{t('选一种预设直接开写，')}<br />{t('或者选定自己的样文，提炼你的风格。')}</>}
            </h1>
            <div className="md-hero-actions">
              <button type="button" className="md-pill" onClick={() => setAdding('text')}><Icon name="pen" size={14} />{t('贴内容')}</button>
              <button type="button" className="md-pill" onClick={() => setAdding('url')}><Icon name="link" size={14} />{t('贴链接')}</button>
            </div>
          </div>
        </section>

        {wikiSkills.length ? (
          <section className="md-style-section" aria-label={t('Wiki 写作技能')}>
            <h2><span aria-hidden="true">📚</span>{t('Wiki 写作技能')}</h2>
            <p className="md-muted md-wiki-skill-hint">{t('直接复用绑定 Wiki 的写作技能作为唯一文风基座，不与内置预设叠加冲突；个人规则会叠加在其之上。')}</p>
            <div className="md-wiki-skill-grid">
              {wikiSkills.map(skill => {
                const isOn = activeId === skill.id
                return (
                  <article key={skill.id} className={`md-tile md-wiki-skill-card ${isOn ? 'is-on' : ''}`}>
                    <div className="md-wiki-skill-head">
                      <strong>{skill.name}</strong>
                      {skill.checkerScript ? <span className="md-wiki-badge is-linked">{t('含检查器')}</span> : null}
                      {skill.checklistPath ? <span className="md-wiki-badge is-topic">{t('含自检表')}</span> : null}
                    </div>
                    <p className="md-wiki-skill-desc">{skill.description || skill.title}</p>
                    <div className="md-wiki-skill-foot">
                      <span className="md-wiki-row-path">{skill.skillPath}</span>
                      <button
                        type="button"
                        className={`md-pill is-small ${isOn ? '' : 'is-primary'}`}
                        onClick={() => dispatchOps([{ op: 'set_style', id: isOn ? null : skill.id }], { label: isOn ? t('取消默认风格') : t('设为默认风格'), silent: true })}
                      >
                        {isOn ? t('当前默认') : t('设为默认')}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        ) : null}

        {mine.length ? (
          <section className="md-style-section" aria-label={t('我的风格')}>
            <h2><span aria-hidden="true">✍️</span>{t('我的风格')}</h2>
            <div className="md-style-grid">{mine.map(style => <StyleCard key={style.id} style={style} active={style.id === activeId} />)}</div>
          </section>
        ) : null}

        <div className="md-style-filter" role="tablist" aria-label={t('博主类型')}>
          {['全部', ...categories].map(name => <button type="button" key={name} role="tab" aria-selected={category === name} className={category === name ? 'is-on' : ''} onClick={() => setCategory(name)}>{t(name)}</button>)}
        </div>

        {shown.map(name => (
          <section key={name} className="md-style-section" aria-label={t(name)}>
            <h2>{t(name)}</h2>
            <div className="md-style-grid">{presets.filter(row => row.category === name).map(style => <StyleCard key={style.id} style={style} active={style.id === activeId} />)}</div>
          </section>
        ))}

        <section className="md-tile md-rules">
          <header className="md-tile-head">
            <h2>{t('写作规则')}</h2>
            <span className="md-tile-meta">{t('每种风格都会遵守')}</span>
            <span className="md-grow" />
            <button type="button" className="md-pill is-small" onClick={loadDesk}>{t('刷新')}</button>
            <button type="button" className="md-pill is-small" onClick={() => learnSkills()}><Icon name="spark" size={13} />{t('从数据中学习')}</button>
            <button type="button" className="md-pill is-small" onClick={exportSkills}><Icon name="bolt" size={13} />{t('导出为 Skill')}</button>
          </header>
          <ul>
            {ruleFileIssues.length ? <li className="md-rule"><div><details className="md-rule-evidence">
              <summary>{t('部分规则文件未登记')}</summary>
              {ruleFileIssues.map(issue => <p key={issue.file}>{issue.file}<br />{issue.message}</p>)}
            </details></div></li> : null}
            {proposed.map(rule)}
            {rules.map(rule)}
            {!proposed.length && !rules.length ? <li className="md-muted md-rule-empty">{t('在对话里说「以后标题都不要超过 20 个字」，这里就会多一条。')}</li> : null}
          </ul>
        </section>
      </div>
      {adding ? <AddStyleDialog initialTab={adding} onClose={() => setAdding(null)} /> : null}
    </div>
  )
}
