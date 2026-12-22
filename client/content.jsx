// 内容管理：看板和表格是同一份数据的两种看法。
import React from 'react'
import { dispatchOps, openItem, setDesk, useDesk } from './desk.js'
import { confirmAction, Empty, Icon, Segmented } from './ui.jsx'
import { plural, t, useLang } from './i18n.js'
import { KIND_LABEL, STATUSES, STATUS_LABEL, displayItem, fmtWhen, posterOf, relativeDay } from './util.js'

function useContentItems() {
  const items = useDesk(s => s.state.items)
  const query = useDesk(s => s.query).trim().toLowerCase()
  const language = useLang()
  return React.useMemo(() => items.filter((raw) => {
    if (!query) return true
    const shown = displayItem(raw)
    return [raw.title, shown.title, raw.production?.title, raw.body, raw.source, raw.platform, raw.platform && t(raw.platform), ...(raw.tags ?? [])].some(v => String(v ?? '').toLowerCase().includes(query))
  }), [items, query, language])
}

function BoardCard({ item: raw }) {
  // 有成稿时显示成稿的标题和封面
  const item = displayItem(raw)
  const poster = posterOf(item)
  return (
    <button
      type="button"
      className="md-board-card"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData('text/media-desk-item', item.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        openItem(item.id, { x: rect.left, y: rect.top, w: rect.width, h: rect.height })
      }}
    >
      {poster ? <img src={poster} alt="" loading="lazy" draggable={false} /> : null}
      <strong>{item.title}</strong>
      <span className="md-board-meta">
        {item.platform ? <span>{t(item.platform)}</span> : null}
        {item.scheduledAt && item.status !== 'published' ? <span className="is-time">{relativeDay(item.scheduledAt)}</span> : null}
        {raw.production?.status === 'done' || item.drafts?.article ? <Icon name="pen" size={12} /> : null}
        {item.drafts?.script ? <Icon name="film" size={12} /> : null}
      </span>
    </button>
  )
}

function Board({ items }) {
  const [over, setOver] = React.useState(null)
  return (
    <div className="md-board">
      {STATUSES.map((status) => {
        // 还停留在灵感状态的分支只是发散草图，不占看板的位置
        const rows = items.filter(i => i.status === status && !(i.parentId && i.status === 'idea'))
        return (
          <section
            key={status}
            className={`md-board-col ${over === status ? 'is-over' : ''}`}
            aria-label={t(STATUS_LABEL[status])}
            onDragOver={(event) => {
              event.preventDefault()
              setOver(status)
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOver(null)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setOver(null)
              const id = event.dataTransfer.getData('text/media-desk-item')
              if (id) dispatchOps([{ op: 'set_status', id, status }], { label: t('修改状态') })
            }}
          >
            <header>
              <span className={`md-dot status-${status}`} />
              <h3>{t(STATUS_LABEL[status])}</h3>
              <span className="md-muted">{rows.length}</span>
            </header>
            <div className="md-board-list">
              {rows.map(item => <BoardCard key={item.id} item={item} />)}
            </div>
          </section>
        )
      })}
    </div>
  )
}

// label 是中文原文，显示时再翻译
const COLUMNS = [
  { key: 'title', label: '内容', get: i => i.title },
  { key: 'status', label: '状态', get: i => STATUSES.indexOf(i.status) },
  { key: 'platform', label: '平台', get: i => i.platform ?? '' },
  { key: 'scheduledAt', label: '排期', get: i => i.scheduledAt ?? '' },
  { key: 'createdAt', label: '记录于', get: i => i.createdAt },
]

function Table({ items }) {
  const [sort, setSort] = React.useState({ key: 'createdAt', dir: -1 })
  const [selected, setSelected] = React.useState(() => new Set())
  const rows = React.useMemo(() => items.map(displayItem), [items])
  const visibleIds = React.useMemo(() => new Set(rows.map(item => item.id)), [rows])
  React.useEffect(() => {
    setSelected(prev => {
      const next = new Set([...prev].filter(id => visibleIds.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [visibleIds])
  const chosen = React.useMemo(() => [...selected].filter(id => visibleIds.has(id)), [selected, visibleIds])
  const sorted = React.useMemo(() => {
    const column = COLUMNS.find(c => c.key === sort.key)
    return [...rows].sort((a, b) => {
      const x = column.get(a)
      const y = column.get(b)
      return (x > y ? 1 : x < y ? -1 : 0) * sort.dir
    })
  }, [rows, sort])
  const allSelected = sorted.length > 0 && sorted.every(item => selected.has(item.id))
  const toggle = id => setSelected(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const batchStatus = async (status) => {
    if (!status || !chosen.length) return
    await dispatchOps(chosen.map(id => ({ op: 'set_status', id, status })), { label: t('批量修改状态') })
    setSelected(new Set())
  }
  const batchDelete = () => confirmAction({
    title: t('批量删除'),
    message: t('确定删除选中的 {n} 条内容？此操作不可撤销。', { n: chosen.length }),
    onConfirm: async () => {
      await dispatchOps(chosen.map(id => ({ op: 'delete_item', id })), { label: t('批量删除'), throwOnError: true })
      setSelected(new Set())
    },
  })
  return (
    <div className="md-table-area">
      {chosen.length ? (
        <div className="md-table-toolbar" role="toolbar" aria-label={t('批量操作')}>
          <span className="md-muted">{t('已选 {n} 条', { n: chosen.length })}</span>
          <select aria-label={t('批量修改状态')} value="" onChange={event => batchStatus(event.target.value)}>
            <option value="">{t('修改状态')}</option>
            {STATUSES.map(status => <option key={status} value={status}>{t(STATUS_LABEL[status])}</option>)}
          </select>
          <button type="button" className="md-btn is-small is-danger" onClick={batchDelete}>{t('批量删除')}</button>
          <button type="button" className="md-btn is-small" onClick={() => setSelected(new Set())}>{t('取消选择')}</button>
        </div>
      ) : null}
      <div className="md-table-wrap">
        <table className="md-table">
          <thead>
            <tr>
              <th className="md-table-check">
                <input
                  type="checkbox"
                  aria-label={t('全选')}
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && !allSelected }}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(sorted.map(item => item.id)))}
                />
              </th>
              {COLUMNS.map(column => (
                <th key={column.key} aria-sort={sort.key === column.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" onClick={() => setSort(s => ({ key: column.key, dir: s.key === column.key ? -s.dir : 1 }))}>
                    {t(column.label)}
                    {sort.key === column.key ? <span className={`md-sort-icon ${sort.dir > 0 ? 'is-asc' : ''}`}><Icon name="chevD" size={11} /></span> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => {
              const poster = posterOf(item)
              return (
                <tr key={item.id} className={selected.has(item.id) ? 'is-selected' : ''} onClick={() => openItem(item.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter') openItem(item.id) }}>
                  <td className="md-table-check" onClick={event => event.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={t('选择 {title}', { title: item.title })}
                      checked={selected.has(item.id)}
                      onChange={() => toggle(item.id)}
                      onClick={event => event.stopPropagation()}
                    />
                  </td>
                  <td className="md-table-title">
                    <span className="md-thumb">{poster ? <img src={poster} alt="" loading="lazy" /> : <span>{item.title.slice(0, 1)}</span>}</span>
                    <span><strong>{item.title}</strong><small>{item.parentId ? `${t('分支')} · ` : ''}{t(KIND_LABEL[item.kind])}{item.source ? ` · ${item.source}` : ''}</small></span>
                  </td>
                  <td><span className={`md-status status-${item.status}`}>{t(STATUS_LABEL[item.status])}</span></td>
                  <td>{item.platform ? t(item.platform) : '—'}</td>
                  <td className="md-nowrap">{item.scheduledAt ? fmtWhen(item.scheduledAt) : '—'}</td>
                  <td className="md-nowrap">{relativeDay(item.createdAt)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function ContentView() {
  useLang()
  const [mode, setMode] = React.useState('board')
  const items = useContentItems()
  const query = useDesk(s => s.query)
  const counts = STATUSES.map(s => items.filter(i => i.status === s && !(i.parentId && s === 'idea')).length)
  const drafts = items.filter(i => i.production?.status === 'done' || i.drafts?.article || i.drafts?.script).length
  return (
    <div className="md-page">
      <header className="md-page-head">
        <div>
          <h1>{t('内容')}</h1>
          <p className="md-page-sub">{[
            t(plural(items.length, '共 1 条', '共 {n} 条'), { n: items.length }),
            t(plural(counts[0], '1 个灵感待推进', '{n} 个灵感待推进'), { n: counts[0] }),
            t('{n} 篇已成稿', { n: drafts }),
            t('{n} 篇已发布', { n: counts[4] }),
          ].join(' · ')}</p>
        </div>
        <span style={{ flex: 1 }} />
        <label className="md-search">
          <Icon name="search" size={15} />
          <input value={query} onChange={e => setDesk({ query: e.target.value })} placeholder={t('搜索标题、标签、平台')} aria-label={t('搜索内容')} />
        </label>
        <Segmented label={t('显示方式')} value={mode} onChange={setMode} options={[{ value: 'board', label: t('看板') }, { value: 'table', label: t('表格') }]} />
      </header>
      {items.length === 0 ? <Empty title={query ? t('没有匹配的内容') : t('还没有内容')} hint={query ? t('换个关键词试试。') : t('到灵感页记下第一条。')} /> : mode === 'board' ? <Board items={items} /> : <Table items={items} />}
    </div>
  )
}
