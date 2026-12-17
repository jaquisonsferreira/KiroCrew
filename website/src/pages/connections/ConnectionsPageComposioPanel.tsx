import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { i18nT } from '../../i18n/t'
import { isElectron } from '../../lib/electron'
import { apiErrorCode } from '../../api/apiError'
import { api, ApiError } from '../../api/client'
import type { ComposioAccount, ComposioChange, ComposioListing, ComposioStatus } from '../../api/client/config'
import { ComposioAccessDialog, modeFor, useAccessLabels } from './ComposioAccessDialog'
import { Btn } from '../../components/ui'
import { ConnectionStateBadge } from './ConnectionsPageCard'
import ProviderLogo, { PROVIDER_LOGO_SLUGS } from './ProviderLogo'

type Row = ComposioStatus['apps'][number]
type Update = (change: ComposioChange) => Promise<void>
const batch = 24
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f\s_-]/g, '').toLowerCase()

export function matchesApp(item: ComposioListing, search: string) {
  return search.trim().toLowerCase().split(/\s+/).every(word =>
    [item.name, item.app, i18nT('composio.source')].some(value => normalize(value).includes(normalize(word))))
}

type CardProps = {
  manage: (id:string)=>void
  row: Row
  targets: Record<string,string>
  update: Update
  busy: boolean
  links: Record<string,string>
  manual: string
  setupRequired: boolean
}

function AccountList({row, update, busy, links, manual}: CardProps) {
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
  const labels = useAccessLabels()
  const [expanded, setExpanded] = useState(false)
  const [broken, setBroken] = useState(false)
  const {app, name, status} = row
  const open = expanded || status === 'pending' || row.accounts?.some(item => item.status === 'pending')
  return <section id={`composio-${app}`} className={`min-w-0 rounded-lg border border-border bg-card p-3.5 shadow-sm ${open ? 'xl:col-span-2 2xl:col-span-3' : ''}`}>
    <header className="flex flex-wrap items-center gap-2">
      {PROVIDER_LOGO_SLUGS.includes(app) ? <ProviderLogo slug={app} /> : row.logo && !broken ?
        <img src={row.logo} alt="" aria-hidden="true" width={20} height={20} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> :
        <span className="rounded bg-bg-hover px-1.5 text-xs">{name[0]}</span>}
      <h3 className="min-w-0 flex-1 text-[14px] font-semibold text-text-strong">
        <Btn type="button" className="max-w-full gap-1 p-0 border-0 text-inherit text-sm hover:text-accent hover:bg-transparent"
          aria-expanded={open} onClick={() => setExpanded(!open)}>
          <span className="truncate">{name}</span><ChevronDown className={`size-3.5 shrink-0 ${open ? 'rotate-180' : ''}`} />
        </Btn>
      </h3>
      <span className="rounded-md bg-accent-subtle px-2 py-0.5 text-[11px] font-medium text-accent">{t('composio.source')}</span>
      {!!row.accounts?.length && <span className="text-xs text-muted">{row.accounts.length}</span>}
      {status !== 'off' && <ConnectionStateBadge state={status === 'active' ? 'connected' : status === 'pending' ? 'waiting-for-approval' : 'needs-attention'} />}
    </header>
    {row.description && <p className={`mt-1.5 break-words text-[12.5px] leading-[17px] text-muted ${open ? '' : 'line-clamp-2'}`}>{row.description}</p>}
    {row.accounts?.filter(item=>item.status==='active').map(item=>{
      const granted = Object.entries(props.targets).filter(([who])=>modeFor(item,who)!=='off')
      return <div key={item.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs">
        <div className="min-w-0 flex-1 basis-36">
          <strong className="block truncate">{item.alias}</strong>
          {granted.length ? granted.map(([who,label])=><p key={who} className="break-words text-muted">{label||t('composio.owner')} · {labels[modeFor(item,who)]}</p>)
            : <p className="text-warn">{t('composio.none')}</p>}
        </div>
        <Btn primary={!granted.length} disabled={busy} onClick={()=>props.manage(item.id)}>{granted.length?t('composio.manage'):t('composio.configure')}</Btn>
      </div>
    })}
    {open && <div className="mt-3 grid gap-2 text-xs">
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
      const style = tab.document.body.style
      style.margin = '0'
      style.minHeight = '100vh'
      style.display = 'grid'
      style.placeItems = 'center'
      style.colorScheme = getComputedStyle(document.documentElement).colorScheme
      style.fontFamily = 'system-ui'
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

export function useComposioGallery(enabled: boolean, search: string, hash = '') {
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
  const [access,setAccess] = useState<{id:string;initial:boolean}>()
  const awaiting = useRef(new Set<string>())
  useEffect(()=>{
    if (/^#composio-[a-f0-9]{24}$/.test(hash)) setAccess({id:hash.slice(10),initial:false})
  },[hash])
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
          awaiting.current.add(linkKey)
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
          awaiting.current.delete(change.account ?? change.app)
          setLinks(prev => ({...prev, [change.account ?? change.app]: ''}))
        }
      }
      if (change?.action === 'connect') setSetupApp('')
      const state = await api.composioStatus()
      setData(state)
      for (const row of state.apps) for (const item of row.accounts??[]) {
        if (item.status==='active' && awaiting.current.delete(item.id)) setAccess({id:item.id,initial:true})
      }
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
  const selectedRow = data?.apps.find(row=>row.accounts?.some(item=>item.id===access?.id))
  const selected = selectedRow?.accounts?.find(item=>item.id===access?.id && item.status==='active')
  const card = (row: Row) => <AppCard manage={id=>setAccess({id,initial:false})} key={row.app} row={row} manual={manualApp} setupRequired={setupApp === row.app} targets={data?.targets ?? {}} update={refresh} busy={busy} links={links} />
  const toolbar = enabled && (data || error) && <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
    {data && selectedRow && selected && <ComposioAccessDialog key={selected.id} row={selectedRow} account={selected} targets={data.targets}
      initial={access?.initial} close={()=>setAccess(undefined)} saved={()=>{setAccess(undefined);void refresh()}}/>}
    {data?.configured && <>
      <Btn primary={filter==='all'} onClick={() => setFilter('all')}>{t('composio.all')}</Btn>
      <Btn primary={filter==='composio'} onClick={() => setFilter('composio')}>{t('composio.source')}</Btn>
      <Btn primary={filter==='connected'} onClick={() => setFilter('connected')}>{t('composio.connected')}</Btn>
    </>}
    {data && !data.configured && <span className="text-muted">{t('composio.setup')}{' '}<a className="underline" href="/settings/secrets">{t('settings.tabs.secrets.label')}</a></span>}
    {error && <span role="alert" className="text-danger">{t('composio.error')}</span>}
    <Btn type="button" className="ml-auto rounded border-transparent p-1 text-muted hover:text-accent" disabled={busy}
      aria-label={t('composio.refresh')} title={t('composio.refresh')} onClick={() => void refresh(undefined,true)}>
      <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />
    </Btn>
  </div>
  return {toolbar, count: rows.length, hideNative: enabled && !!data?.configured && filter !== 'all',
    busy, connected: active.map(card), cards: available.slice(0,limit).map(card),
    more: available.length > limit && <div className="col-span-full text-center"><Btn onClick={() => setLimit(limit + batch)}>{t('composio.more')}</Btn></div>}
}
