import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../../api/client'
import type {
  AccessMode,
  AppPermission,
  ComposioAccount,
  ComposioStatus,
  ComposioTool,
} from '../../api/client/config'
import SimpleSelect from '../../components/SimpleSelect'
import { Btn, SearchInput } from '../../components/ui'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'

type Row = ComposioStatus['apps'][number]
const modes: AccessMode[] = ['off', 'read', 'write', 'full', 'custom']

export function useAccessLabels() {
  const { t } = useTranslation()
  return {
    off: t('composio.off'),
    read: t('composio.read'),
    write: t('composio.write'),
    full: t('composio.full'),
    custom: t('composio.custom'),
  }
}

export function modeFor(account: ComposioAccount, who: string): AccessMode {
  return account.profiles?.[who] ?? (account.grants[who] || account.selected?.[who]?.length ? 'custom' : 'off')
}

function actions(tools: ComposioTool[], mode: AccessMode) {
  if (mode === 'off' || mode === 'custom') return []
  return tools
    .filter(
      ({ level }) =>
        level === 'read' || (level === 'write' && mode !== 'read') || (level === 'full' && mode === 'full'),
    )
    .map((item) => item.slug)
}

function ActionList({
  tools,
  selected,
  change,
}: {
  tools: ComposioTool[]
  selected: string[]
  change: (next: string[]) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [original] = useState(() => new Set(selected))
  const available = new Set(tools.map((item) => item.slug))
  const missing = selected
    .filter((slug) => !available.has(slug))
    .map((slug) => ({ slug, name: slug, readOnly: false }))
  const sorted = [...tools].sort((a,b) => Number(original.has(b.slug)) - Number(original.has(a.slug)))
  const matches = [...missing, ...sorted].filter((tool) =>
    (tool.slug + ' ' + tool.name).toLowerCase().includes(search.toLowerCase().trim()),
  )
  return (
    <div className="mt-3 grid gap-2">
      <SearchInput
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label={t('composio.findTool')}
        placeholder={t('composio.findTool')}
      />
      <div className="max-h-56 overflow-y-auto rounded-md border border-border px-3">
        {matches.map((tool) => (
          <label key={tool.slug} className="flex items-center gap-2 border-b border-border py-2 last:border-0">
            <input
              type="checkbox"
              aria-label={tool.name}
              checked={selected.includes(tool.slug)}
              onChange={(event) =>
                change(event.target.checked ? [...selected, tool.slug] : selected.filter((s) => s !== tool.slug))
              }
            />
            <span className="min-w-0 flex-1 break-words">
              {tool.name}
              <code className="block break-all text-[10px] text-muted">{tool.slug}</code>
            </span>
            <span className={tool.readOnly ? 'text-muted' : 'text-warn'}>
              {tool.readOnly ? t('composio.read') : t('composio.mayWrite')}
            </span>
          </label>
        ))}
        {!matches.length && <p className="py-2 text-muted">{t('pages.connectionsPage.no_matching_services')}</p>}
      </div>
    </div>
  )
}

type Props = {
  row: Row
  account: ComposioAccount
  targets: Record<string, string>
  initial?: boolean
  botOnly?: boolean
  close: () => void
  saved: () => void
}

export function ComposioAccessDialog({ row, account, targets, initial, botOnly, close, saved }: Props) {
  const { t } = useTranslation()
  const labels = useAccessLabels()
  const [alias, setAlias] = useState(account.alias)
  const [tools, setTools] = useState<ComposioTool[]>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Record<string, AppPermission>>(
    (): Record<string, AppPermission> =>
      initial && 'owner' in targets && Object.keys(targets).every((who) => modeFor(account, who) === 'off')
        ? { owner: { mode: 'read', default: false } }
        : {},
  )
  useEffect(() => {
    let live = true
    api
      .composioAccess(row.app)
      .then((result) => {
        if (!live) return
        setTools(result.tools)
        if (!result.tools.some((tool) => tool.level === 'read'))
          setDraft((previous) => (previous.owner?.mode === 'read' ? {} : previous))
      })
      .catch(() => {
        if (live) setError(true)
      })
    return () => {
      live = false
    }
  }, [row.app])
  const duplicate = row.accounts?.some(
    (item) => item.id !== account.id && item.alias.toLowerCase() === alias.trim().toLowerCase(),
  )
  const renamed = alias.trim() !== account.alias
  const invalid = Object.values(draft).some(
    ({ mode, tools: chosen }) =>
      mode !== 'keep' &&
      mode !== 'off' &&
      (!tools ||
        (mode === 'custom'
          ? !chosen?.length || chosen.some((slug) => !tools.some((item) => item.slug === slug))
          : !actions(tools, mode).length)),
  )
  const save = async () => {
    setBusy(true)
    try {
      await api.composioChange({
        action: 'access',
        app: row.app,
        account: account.id,
        permissions: draft,
        ...(renamed ? { alias: alias.trim() } : {}),
      })
      saved()
    } catch {
      setError(true)
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent maxWidth={590} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t('composio.configure')} · {row.name}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="grid grid-cols-1 content-start gap-3 text-xs">
          {botOnly ? (
            <strong>{account.alias}</strong>
          ) : (
            <label className="grid gap-1.5 text-muted">
              {t('backupAccounts.label')}
              <input
                aria-label={t('backupAccounts.label')}
                className="rounded-md border border-border bg-transparent px-3 py-2 text-sm text-text"
                maxLength={64}
                disabled={busy}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
              {duplicate && (
                <span role="alert" className="text-danger">
                  {t('backupAccounts.labelError')}
                </span>
              )}
            </label>
          )}
          <p className="text-muted">{t('composio.scope')}</p>
          {!tools && !error && <p>{t('settings.secrets.loading')}</p>}
          {Object.entries(targets).map(([who, label]) => {
            const current = draft[who]
            const mode = !current || current.mode === 'keep' ? modeFor(account, who) : current.mode
            const original =
              account.selected?.[who] ??
              row.tools.slice(0, account.grants[who] === 'read' ? 1 : account.grants[who] === 'write' ? 2 : 0)
            const selected =
              current?.tools ??
              (mode === 'off' ? [] : !current || current.mode === 'keep' ? original : actions(tools ?? [], mode))
            const isDefault = current?.default ?? account.defaults.includes(who)
            const update = (value: AppPermission) => setDraft((prev) => ({ ...prev, [who]: value }))
            const options = modes.filter(
              (key) =>
                key === mode || key === 'off' || (tools && (key === 'custom' || actions(tools, key).length)),
            )
            return (
              <fieldset key={who} disabled={busy} className="min-w-0 border-t border-border py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {label || t('composio.owner')}{' '}
                    {selected.length > 0 && <span className="text-muted">· {selected.length}</span>}
                  </span>
                  <SimpleSelect
                    aria-label={label || t('composio.owner')}
                    value={mode}
                    options={options}
                    optionLabels={options.map((key) => labels[key])}
                    disabled={busy}
                    onChange={(value) => {
                      const next = modes.find((key) => key === value)
                      if (next)
                        update({
                          mode: next,
                          default: next !== 'off' && isDefault,
                          ...(next === 'custom' ? { tools: selected } : {}),
                        })
                    }}
                  />
                </div>
                {mode !== 'off' && (row.accounts?.length ?? 0) > 1 && (
                  <label className="mt-2 inline-flex items-center gap-2 text-muted">
                    <input
                      aria-label={t('components.jobForm.default')}
                      type="checkbox"
                      checked={isDefault}
                      onChange={(e) =>
                        update({ ...current, mode: current?.mode ?? 'keep', default: e.target.checked })
                      }
                    />
                    {t('components.jobForm.default')}
                  </label>
                )}
                {mode === 'custom' && tools && (
                  <ActionList
                    tools={tools}
                    selected={selected}
                    change={(next) => update({ mode, default: isDefault, tools: next })}
                  />
                )}
              </fieldset>
            )
          })}
          {error && (
            <p role="alert" className="text-danger">
              {t('composio.error')}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Btn type="button" disabled={busy} onClick={close}>
            {initial ? t('composio.later') : t('pages.connectionsPage.cancel')}
          </Btn>
          <Btn
            type="button"
            primary
            disabled={busy || !alias.trim() || duplicate || invalid || (!renamed && !Object.keys(draft).length)}
            onClick={() => void save()}
          >
            {t('settings.secrets.save')}
          </Btn>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
