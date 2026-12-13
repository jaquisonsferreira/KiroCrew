import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { isElectron } from '../../lib/electron'
import { apiErrorCode } from '../../api/apiError'
import { api, ApiError } from '../../api/client'
import type { ComposioAccount, ComposioChange, ComposioListing, ComposioStatus, ComposioTool } from '../../api/client/config'
import SimpleSelect from '../../components/SimpleSelect'
import { Badge, Btn, SearchInput } from '../../components/ui'
import { ConnectionStateBadge } from './ConnectionsPageCard'
import ProviderLogo, { PROVIDER_LOGO_SLUGS } from './ProviderLogo'

type Row = ComposioStatus['apps'][number]
type Update = (change: ComposioChange) => Promise<void>
const batch = 24
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f\s_-]/g, '').toLowerCase()

export function matchesApp(item: ComposioListing, search: string) {
  return search.trim().toLowerCase().split(/\s+/).every(word =>
    [item.name, item.app, 'Composio'].some(value => normalize(value).includes(normalize(word))))
}

function ToolPicker({row, target, update, busy}: {row: Row; target: string; update: Update; busy: boolean}) {
  const {t} = useTranslation()
  const [search, setSearch] = useState('')
  const [cursor, setCursor] = useState('')
  const [next, setNext] = useState('')
  const [tools, setTools] = useState<ComposioTool[]>([])
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let current = true
    setLoading(true)
    setError(false)
    const timer = window.setTimeout(() => {
      api.composioTools(row.app, search, cursor).then(page => {
        if (!current) return
        setTools(previous => cursor ? [...previous, ...page.tools] : page.tools)
        setNext(page.cursor)
      }).catch(() => { if (current) setError(true) })
        .finally(() => { if (current) setLoading(false) })
    }, 300)
    return () => { current = false; window.clearTimeout(timer) }
  }, [row.app, search, cursor])
  const mode = row.grants[target]
  const selected = row.selected?.[target] ?? row.tools.slice(0, mode === 'read' ? 1 : mode === 'write' ? 2 : 0)
  const toggle = (tool: string, enabled: boolean) => void update({action:'select', app:row.app, target, tool, enabled})
  return <div className="mt-2 grid gap-2">
    <SearchInput value={search} onChange={event => {
      setSearch(event.target.value.slice(0, 128))
      setCursor('')
      setTools([])
      setNext('')
    }} placeholder={t('composio.findTool')} aria-label={t('composio.findTool')} />
    <div className="max-h-72 overflow-auto">
      {selected.filter(slug => !tools.some(tool => tool.slug === slug)).map(slug =>
        <label key={slug} className="flex items-center gap-2 py-1 text-xs">
          <input type="checkbox" aria-label={slug} checked disabled={busy} onChange={() => toggle(slug, false)} />
          <code className="break-all">{slug}</code>
        </label>)}
      {tools.map(tool => <label key={tool.slug} className="flex items-center gap-2 border-b border-border py-2 text-xs">
        <input type="checkbox" aria-label={tool.name} disabled={busy} checked={selected.includes(tool.slug)}
          onChange={event => toggle(tool.slug, event.target.checked)} />
        <span className="min-w-0 flex-1 break-words">{tool.name}<code className="block break-all text-[11px] text-muted">{tool.slug}</code></span>
        <Badge variant="muted">{tool.readOnly ? t('composio.read') : t('composio.mayWrite')}</Badge>
      </label>)}
      {loading && <span>{t('settings.secrets.loading')}</span>}
      {error && <p role="alert">{t('composio.error')}</p>}
      {!loading && !error && next && <Btn onClick={() => setCursor(next)}>{t('composio.more')}</Btn>}
      {!loading && !error && !tools.length && <span>{t('pages.connectionsPage.no_matching_services')}</span>}
    </div>
  </div>
}

function Access({row, targets, update, busy, defaults}: {defaults: string[]; row: Row; targets: Record<string, string>; update: Update; busy: boolean}) {
  const {t} = useTranslation()
  const [who, setWho] = useState('')
  return <div className="grid gap-2">
    {Object.entries(targets).map(([target, label]) => {
      const count = row.selected?.[target]?.length ?? 0
      const preset = row.tools.length > 0
      return <div key={target} className="border-t border-border pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium">{label || t('composio.owner')}</span>
          <div className="flex flex-wrap items-center gap-2">
            {(count > 0 || row.grants[target]) && <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" aria-label={t('components.jobForm.default')} checked={defaults.includes(target)}
                disabled={busy} onChange={event => void update({action:'default',app:row.app,target,enabled:event.target.checked})} />
              {t('components.jobForm.default')}
            </label>}
            {(preset || count > 0) ? <SimpleSelect
              aria-label={label || t('composio.owner')}
              disabled={busy}
              options={['off', ...(count ? ['custom'] : []), ...(preset ? ['read', 'write'] : [])]}
              optionLabels={[t('composio.off'), ...(count ? [`${t('pages.overview.mcpTab.tools')} (${count})`] : []),
                ...(preset ? [t('composio.read'), t('composio.write')] : [])]}
              value={count ? 'custom' : row.grants[target] ?? 'off'}
              onChange={mode => {
                if (mode === 'read' || mode === 'write' || mode === 'off') void update({action: 'grant', app: row.app, target, mode})
              }}
            /> : <span className="text-muted">{t('composio.off')}</span>}
            <Btn aria-expanded={who === target} onClick={() => setWho(who === target ? '' : target)}>{t('pages.overview.mcpTab.tools')}</Btn>
          </div>
        </div>
        {who === target && <ToolPicker row={row} target={target} update={update} busy={busy} />}
      </div>
    })}
  </div>
}

type CardProps = {
  row: Row
  targets: Record<string,string>
  update: Update
  busy: boolean
  links: Record<string,string>
  manual: string
  setupRequired: boolean
}

function AccountList({row, targets, update, busy, links, manual}: CardProps) {
  const {t} = useTranslation()
  const [chosen, setChosen] = useState('')
  const [editing, setEditing] = useState<'add'|'rename'|''>('')
  const [alias, setAlias] = useState('')
  const [confirm, setConfirm] = useState(false)
  const accounts: ComposioAccount[] = row.accounts ?? (row.status === 'off' ? [] : [{
    id: '', alias: row.name, status:row.status, grants:row.grants, selected:row.selected, defaults:[],
  }])
  const pending = accounts.find(item => item.status === 'pending')
  const pendingId = pending?.id
  useEffect(() => {
    if (pendingId) setChosen(pendingId)
  }, [pendingId])
  const current = accounts.find(item => item.id === chosen) ?? pending ?? accounts[0]
  if (!current) return null
  const {id, status} = current
  const app = row.app
  const linkKey = id || app
  const scoped: Update = change => update(id ? {...change, account:id} : change)
  const duplicate = accounts.some(item => (editing !== 'rename' || item.id !== id) &&
    item.alias.toLowerCase() === alias.trim().toLowerCase())
  const save = () => {
    if (busy || !alias.trim() || duplicate) return
    if (editing === 'add') {
      setChosen('')
      void update({action:'connect', app, alias:alias.trim()})
    } else void scoped({action:'rename', app, alias:alias.trim()})
    setEditing('')
  }
  return <div className="grid min-w-0 gap-3">
    <div className="flex flex-wrap items-center gap-2">
      {accounts.map(item => <Btn key={item.id} primary={id===item.id} aria-pressed={id===item.id}
        disabled={busy} onClick={() => { setChosen(item.id); setEditing(''); setConfirm(false) }}>
        <span className="max-w-48 truncate">{item.alias}</span>
      </Btn>)}
      {accounts.length < 10 && !pending && <Btn disabled={busy}
        onClick={() => { setEditing('add'); setAlias(''); setConfirm(false) }}>{t('backupAccounts.add')}</Btn>}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <ConnectionStateBadge state={status === 'active' ? 'connected' : status === 'pending' ? 'waiting-for-approval' : 'needs-attention'} />
      <Btn disabled={busy} onClick={() => { setEditing('rename'); setAlias(current.alias); setConfirm(false) }}>{t('components.sessionActionsMenu.rename')}</Btn>
    </div>
    {editing && <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); save() }}>
      <input className="min-w-0 rounded-md border border-border bg-transparent px-2 py-1.5" maxLength={64}
        aria-label={t('backupAccounts.label')} placeholder={t('backupAccounts.label')} value={alias}
        onChange={event => setAlias(event.target.value)} />
      <Btn type="submit" primary disabled={busy || duplicate || !alias.trim()}>
        {editing === 'add' ? t('pages.connectionsPage.connect') : t('settings.secrets.save')}
      </Btn>
      <Btn type="button" onClick={() => setEditing('')}>{t('pages.connectionsPage.cancel')}</Btn>
      {duplicate && <span role="alert">{t('backupAccounts.labelError')}</span>}
    </form>}
    {status === 'active' && <Access key={id} row={{...row,...current}} targets={targets} update={scoped} busy={busy} defaults={current.defaults} />}
    {status === 'pending' && links[linkKey] && <a className={manual === linkKey ? 'justify-self-start rounded-md bg-accent px-3 py-2 text-accent-fg' : 'justify-self-start text-accent underline'} href={links[linkKey]} target="_blank" rel="noopener noreferrer">{t('accountLogin.open')}</a>}
    <div className="flex flex-wrap items-center gap-2">
      {confirm ? <>
        <span>{t('composio.confirm', {name:current.alias})}</span>
        <Btn disabled={busy} onClick={() => {setConfirm(false); setChosen(''); void scoped({action:'disconnect',app})}}>{t('pages.connectionsPage.disconnect')}</Btn>
        <Btn disabled={busy} onClick={() => setConfirm(false)}>{t('pages.connectionsPage.cancel')}</Btn>
      </> : <Btn disabled={busy} onClick={() => {setEditing(''); setConfirm(true)}}>{t('pages.connectionsPage.disconnect')}</Btn>}
    </div>
  </div>
}

function AppCard(props: CardProps) {
  const {row, update, busy, setupRequired} = props
  const {t} = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [broken, setBroken] = useState(false)
  const {app, name, status, tools} = row
  const open = expanded || status === 'pending' || row.accounts?.some(item => item.status === 'pending')
  return <section id={`composio-${app}`} className={`min-w-0 rounded-lg border border-border bg-card p-3.5 shadow-sm ${open ? 'xl:col-span-2 2xl:col-span-3' : ''}`}>
    <header className="flex flex-wrap items-center gap-2">
      {PROVIDER_LOGO_SLUGS.includes(app) ? <ProviderLogo slug={app} /> : row.logo && !broken ?
        <img src={row.logo} alt="" aria-hidden="true" width={20} height={20} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> :
        <span className="rounded bg-bg-hover px-1.5 text-xs">{name[0]}</span>}
      <h3 className="min-w-0 flex-1 text-[14px] font-semibold text-text-strong">
        <button type="button" className="inline-flex max-w-full items-center gap-1 hover:text-accent"
          aria-expanded={open} onClick={() => setExpanded(!open)}>
          <span className="truncate">{name}</span><ChevronDown className={`size-3.5 shrink-0 ${open ? 'rotate-180' : ''}`} />
        </button>
      </h3>
      <span className="rounded-md bg-accent-subtle px-2 py-0.5 text-[11px] font-medium text-accent">{t('composio.source')}</span>
      {!!row.accounts?.length && <span className="text-xs text-muted">{row.accounts.length}</span>}
      {status !== 'off' && <ConnectionStateBadge state={status === 'active' ? 'connected' : status === 'pending' ? 'waiting-for-approval' : 'needs-attention'} />}
    </header>
    {row.description && <p className={`mt-1.5 break-words text-[12.5px] leading-[17px] text-muted ${open ? '' : 'line-clamp-2'}`}>{row.description}</p>}
    {open && <div className="mt-3 grid gap-2 text-xs">
      {tools.length > 0 && <div className="break-all text-muted">
        <p>{t('composio.read')} · <code>{tools[0]}</code></p>
        <p>{t('composio.write')} · <code>{tools[1]}</code></p>
      </div>}
      <AccountList {...props} />
    </div>}
    {status === 'off' && row.customOAuth && <div className="mt-2 text-xs text-muted">
      {setupRequired ? <p role="alert" className="text-warn">{t('composio.oauthNeeded', {name})}</p> : <span>{t('composio.oauthOwn')}</span>}{' '}
      <a href="https://dashboard.composio.dev/~/project/auth-configs" target="_blank" rel="noopener noreferrer" className="text-accent underline">{t('composio.oauthSetup')}</a>
    </div>}
    {status === 'off' && <div className="mt-2.5 flex justify-end text-xs text-muted">
      {row.noAuth ? t('composio.noAuth') : <Btn primary disabled={busy} onClick={() => void update({action:'connect',app})}>{t('pages.connectionsPage.connect')}</Btn>}
    </div>}
  </section>
}

function reserveApprovalTab(label: string): Window | null {
  if (isElectron) return null
  let tab: Window | null = null
  try {
    tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
      tab.document.title = label
      tab.document.body.textContent = label
      tab.document.body.style.cssText = 'margin:0;min-height:100vh;display:grid;place-items:center;color-scheme:light dark;font:14px system-ui'
    }
    return tab
  } catch {
    tab?.close()
    return null
  }
}

function approvalUrl(raw: string | undefined): string {
  const url = new URL(raw ?? '')
  if (url.origin !== 'https://connect.composio.dev' || url.username || url.password) {
    throw new Error('invalid_composio_origin')
  }
  return url.href
}

export function useComposioGallery(enabled: boolean, search: string) {
  const { t } = useTranslation()
  const [data, setData] = useState<ComposioStatus>()
  const [catalog, setCatalog] = useState<ComposioListing[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [manualApp, setManualApp] = useState('')
  const [setupApp, setSetupApp] = useState('')
  const [filter, setFilter] = useState<'all'|'composio'|'connected'>('all')
  const [limit, setLimit] = useState(batch)
  const [links, setLinks] = useState<Record<string,string>>({})
  const pendingTab = useRef<Window | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      pendingTab.current?.close()
      pendingTab.current = null
    }
  }, [])
  const refresh = useCallback(async (change?: ComposioChange, reload = false) => {
    const tab = change?.action === 'connect' ? reserveApprovalTab(t('pages.connectionsPage.connecting')) : null
    if (tab) pendingTab.current = tab
    setBusy(true)
    setError(false)
    try {
      if (change) {
        const result = await api.composioChange(change)
        if (!mounted.current) return
        if (change.action === 'connect') {
          const url = approvalUrl(result.url)
          const linkKey = result.account ?? change.app
          setManualApp(!isElectron && (!tab || tab.closed) ? linkKey : '')
          try {
            if (isElectron) window.open(url, '_blank', 'noopener,noreferrer')
            else if (tab && !tab.closed) tab.location.replace(url)
          } catch {
            tab?.close()
            setManualApp(linkKey)
          }
          setLinks(prev => ({...prev, [linkKey]: url}))
          pendingTab.current = null
        } else if (change.action === 'disconnect') {
          setLinks(prev => ({...prev, [change.account ?? change.app]: ''}))
        }
      }
      if (change?.action === 'connect') setSetupApp('')
      const state = await api.composioStatus()
      setData(state)
      const waiting = new Set(state.apps.flatMap(row => row.accounts
        ? row.accounts.filter(item => item.status === 'pending').map(item => item.id)
        : row.status === 'pending' ? [row.app] : []))
      setLinks(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => waiting.has(key))))
      if (reload && state.configured) setCatalog((await api.composioCatalog()).apps)
    } catch (reason) {
      if (change?.action === 'connect' && apiErrorCode(reason) === 'composio_oauth_required') setSetupApp(change.app)
      else if (reason instanceof ApiError && reason.status === 403 && !change) setData(undefined)
      else setError(true)
    } finally {
      if (tab && pendingTab.current === tab) {
        tab.close()
        pendingTab.current = null
      }
      setBusy(false)
    }
  }, [t])
  useEffect(() => { if (enabled) void refresh(undefined, true) }, [enabled, refresh])
  useEffect(() => {
    if (!enabled || busy || error || !data?.apps.some(row => row.accounts?.some(item => links[item.id] && item.status === 'pending') || (links[row.app] && row.status === 'pending'))) return
    const timer = window.setTimeout(() => void refresh(), 6000)
    return () => window.clearTimeout(timer)
  }, [busy, data, enabled, error, links, refresh])
  useEffect(() => {setLimit(batch)}, [search,filter])
  const rows = useMemo(() => {
    if (!enabled || !data?.configured) return []
    const records = new Map(data.apps.map(row => [row.app,row]))
    const merged = new Map<string,Row>()
    for (const entry of catalog) {
      if (!matchesApp(entry,search)) continue
      const account = records.get(entry.app)
      merged.set(entry.app, account ? {...entry,...account} : {...entry,tools:[],status:'off',grants:{}})
    }
    for (const row of data.apps) if (!merged.has(row.app) && matchesApp(row,search)) merged.set(row.app,row)
    return [...merged.values()].filter(row => filter !== 'connected' || row.status==='active')
  }, [enabled,data,catalog,search,filter])
  const active = rows.filter(row => row.status !== 'off')
  const available = rows.filter(row => row.status === 'off')
  const card = (row: Row) => <AppCard key={row.app} row={row} manual={manualApp} setupRequired={setupApp === row.app} targets={data?.targets ?? {}} update={refresh} busy={busy} links={links} />
  const toolbar = enabled && (data || error) && <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
    {data?.configured && <>
      <Btn primary={filter==='all'} onClick={() => setFilter('all')}>{t('composio.all')}</Btn>
      <Btn primary={filter==='composio'} onClick={() => setFilter('composio')}>{t('composio.source')}</Btn>
      <Btn primary={filter==='connected'} onClick={() => setFilter('connected')}>{t('composio.connected')}</Btn>
    </>}
    {data && !data.configured && <span className="text-muted">{t('composio.setup')}{' '}<a className="underline" href="/settings/secrets">{t('settings.tabs.secrets.label')}</a></span>}
    {error && <span role="alert" className="text-danger">{t('composio.error')}</span>}
    <button type="button" className="ml-auto rounded p-1 text-muted hover:text-accent" disabled={busy}
      aria-label={t('composio.refresh')} title={t('composio.refresh')} onClick={() => void refresh(undefined,true)}>
      <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />
    </button>
  </div>
  return {toolbar, count: rows.length, hideNative: enabled && !!data?.configured && filter !== 'all',
    busy, connected: active.map(card), cards: available.slice(0,limit).map(card),
    more: available.length > limit && <div className="col-span-full text-center"><Btn onClick={() => setLimit(limit + batch)}>{t('composio.more')}</Btn></div>}
}
