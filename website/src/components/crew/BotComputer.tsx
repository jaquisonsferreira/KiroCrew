import { DesktopActivity, DesktopOverlay, useDesktopPreferences } from './DesktopActivity'
import { useDesktopFeed } from './useDesktopFeed'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Globe, Monitor, Terminal } from 'lucide-react'
import { useImeGuard } from '../../hooks/useImeGuard'
import { api } from '../../api/client'
import type { DesktopInput, DesktopSettings, DesktopStatus } from '../../api/client/config'
import SimpleSelect from '../SimpleSelect'
import { Btn } from '../ui'

const keys: Readonly<Record<string, string | null>> = {
  Shift: null,
  Meta: null,
  Alt: null,
  Control: null,
  Escape: null,
  Enter: 'Return',
  Backspace: 'BackSpace',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ' ': 'space',
  PageDown: 'Page_Down',
  PageUp: 'Page_Up',
}

type ComputerProps = { name: string; compact?: boolean }
type ComputerCommand = Parameters<typeof api.botComputer>[1]
type Resources = Omit<DesktopSettings, 'context'>

export function BotComputer(props: ComputerProps) {
  return <Computer key={props.name} {...props} />
}

function Computer({ name, compact = false }: ComputerProps) {
  const { t } = useTranslation()
  const ime = useImeGuard()
  const client = useQueryClient()
  const [selected, setContext] = useState<string>()
  const [edits, setEdits] = useState<Resources>()
  const [failed, setFailed] = useState(false)
  const queryKey = ['bot-computer', name] as const
  const command = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: (action: ComputerCommand) => api.botComputer(name, action),
    onMutate: () => {
      setFailed(false)
      return client.cancelQueries({ queryKey })
    },
    onSuccess: (result) => {
      client.setQueryData(queryKey, result)
      setContext(undefined)
      setEdits(undefined)
    },
  })
  const status = useQuery({
    queryKey,
    queryFn: () => api.botComputer(name, { op: 'status' }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state: { data } }) =>
      data?.settings?.auto && !data.running && !edits && !command.isPending ? 5000 : false,
  })
  const state = status.data
  const busy = status.isPending || command.isPending
  const manage = command.mutate
  const context = selected ?? (state?.context || Object.keys(state?.contexts ?? {}).find((key) => state?.contexts[key] === 'local') || '')
  const { auto, cpus, memory, idle } = state?.settings ?? { auto: false, cpus: 2, memory: 2, idle: 30 }
  const draft = edits ?? { auto, cpus, memory, idle }
  const saved = !edits && command.isSuccess && command.variables.op === 'configure'
  const view = useDesktopPreferences(name)
  const sync = useCallback(
    (patch: Pick<DesktopStatus, 'manual' | 'paused' | 'running'>) =>
      client.setQueryData<DesktopStatus>(['bot-computer', name], (prev) => prev && { ...prev, ...patch }),
    [client, name],
  )
  const { image, offline, events, area, clock, live, next } = useDesktopFeed(
    name,
    !!state?.running,
    view.prefs.quality,
    sync,
  )
  const queue = useRef(Promise.resolve())
  const panel = useRef<HTMLDivElement>(null)
  function change(patch: Partial<Resources>) {
    setEdits({ ...draft, ...patch })
  }
  function input(data: DesktopInput) {
    if (!state?.manual || busy || !image) return
    queue.current = queue.current
      .then(async () => {
        await api.botInput(name, data)
      })
      .catch(() => setFailed(true))
  }
  function click(event: MouseEvent<HTMLButtonElement>, op: 'click' | 'right') {
    event.preventDefault()
    event.currentTarget.focus()
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.floor(((event.clientX - rect.left) * 1280) / rect.width)
    const y = Math.floor(((event.clientY - rect.top) * 800) / rect.height)
    if (x >= 0 && y >= 0 && x < 1280 && y < 800) input({ op, x, y })
  }
  function keyboard(event: KeyboardEvent<HTMLButtonElement>) {
    const keyName = Object.hasOwn(keys, event.key) ? keys[event.key] : event.key
    if (!state?.manual || keyName === null) return
    if (!ime.claimKey(event)) return
    event.preventDefault()
    if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey)
      input({ op: 'type', text: event.key })
    else {
      const key = [
        (event.ctrlKey || event.metaKey) && 'ctrl',
        event.altKey && 'alt',
        event.shiftKey && 'shift',
        keyName,
      ]
        .filter(Boolean)
        .join('+')
      input({ op: 'key', key })
    }
  }
  const options = Object.keys(state?.contexts ?? {})
  return (
    <div className="grid gap-4 text-[13px]">
      {(!compact || !state?.running) && (
        <div className="flex items-start gap-3">
          <Monitor size={20} className="mt-0.5 shrink-0 text-accent" />
          <div className="grid flex-1 gap-1">
            <h3 className="font-semibold">{t('botDesktop.isolated')}</h3>
            <p className="max-w-2xl text-xs leading-relaxed text-muted">{t('botDesktop.description')}</p>
          </div>
        </div>
      )}
      {state && !state.running && (
        <div className="flex flex-wrap items-center gap-3">
          <SimpleSelect
            aria-label={t('botDesktop.title')}
            options={options}
            optionLabels={options.map(
              (key) =>
                (state.contexts[key] === 'remote'
                  ? t('pages.servicesTab.remote')
                  : t('components.instanceTabBar.local')) +
                ' · ' +
                key,
            )}
            value={context}
            onChange={(value) => {
              setContext(value)
              if (state.settings) change({})
            }}
            disabled={busy}
          />
          <Btn primary disabled={!context || busy || !!edits} onClick={() => void manage({ op: 'start', context })}>
            {t('botDesktop.start')}
          </Btn>
          {state.settings?.auto && <span className="text-xs text-accent">{t('botDesktop.automatic')}</span>}
          <details className="w-full rounded-lg border border-border px-3 py-2">
            <summary className="cursor-pointer font-medium">{t('botDesktop.resources')}</summary>
            <div className="mt-3 grid gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <SimpleSelect
                  aria-label="CPU"
                  options={['1', '2', '4']}
                  optionLabels={['1 CPU', '2 CPU', '4 CPU']}
                  value={String(draft.cpus)}
                  disabled={busy}
                  onChange={(v) => change({ cpus: Number(v) })}
                />
                <SimpleSelect
                  aria-label="RAM"
                  options={['1', '2', '4', '8']}
                  optionLabels={['1 GiB', '2 GiB', '4 GiB', '8 GiB']}
                  value={String(draft.memory)}
                  disabled={busy}
                  onChange={(v) => change({ memory: Number(v) })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span>{t('botDesktop.suspend')}</span>
                <SimpleSelect
                  aria-label={t('botDesktop.suspend')}
                  options={['0', '15', '30', '60', '120']}
                  optionLabels={[t('botDesktop.never'), '15 min', '30 min', '60 min', '120 min']}
                  value={String(draft.idle)}
                  disabled={busy}
                  onChange={(v) => change({ idle: Number(v) })}
                />
              </div>
              <label className="flex items-center gap-2">
                <input
                  aria-label={t('botDesktop.automatic')}
                  type="checkbox"
                  checked={draft.auto}
                  disabled={busy}
                  onChange={(e) => change({ auto: e.target.checked })}
                />
                {t('botDesktop.automatic')}
              </label>
              <div className="flex items-center gap-2">
                <Btn
                  disabled={!context || busy}
                  onClick={() => void manage({ op: 'configure', context, ...draft })}
                >
                  {t('settings.secrets.save')}
                </Btn>
                {saved && <span role="status">{t('botDesktop.saved')}</span>}
              </div>
            </div>
          </details>
        </div>
      )}
      {busy && (
        <span role="status" className="text-muted">
          {t('settings.secrets.loading')}
        </span>
      )}
      {(failed || offline || status.isError || command.isError) && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
          {t('botDesktop.error')}
          <Btn disabled={busy} onClick={() => void manage({ op: 'status' })}>
            {t('pages.sessionsTab.retry')}
          </Btn>
        </div>
      )}
      {state?.running && (
        <div className="grid min-w-0 content-start gap-2 bg-card" ref={panel}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto font-medium">
              {state.context} ·{' '}
              {state.manual
                ? t('botDesktop.manual')
                : state.paused
                  ? t('pages.chatSidebar.stale_collapse_paused')
                  : name}
            </span>
            {!state.manual && (
              <Btn disabled={busy} onClick={() => void manage({ op: state.paused ? 'resume' : 'pause' })}>
                {state.paused ? t('botDesktop.resume') : t('botDesktop.pause')}
              </Btn>
            )}
            <Btn disabled={busy} onClick={() => void manage({ op: state.manual ? 'release' : 'take' })}>
              {state.manual ? t('botDesktop.release') : t('appSdk.browserView.take_over')}
            </Btn>
            {document.fullscreenEnabled && (
              <Btn
                onClick={() =>
                  void (
                    document.fullscreenElement ? document.exitFullscreen() : panel.current?.requestFullscreen()
                  )?.catch(() => setFailed(true))
                }
              >
                {t('components.artifactPanel.full_screen')}
              </Btn>
            )}
            <Btn disabled={busy} onClick={() => void manage({ op: 'stop' })}>
              {t('apps.mochi.chat.stop')}
            </Btn>
          </div>
          {state.manual && (
            <div className="flex flex-wrap gap-2">
              <Btn onClick={() => input({ op: 'browser' })}>
                <Globe size={14} /> Firefox
              </Btn>
              <Btn onClick={() => input({ op: 'terminal' })}>
                <Terminal size={14} />
                {t('app.terminal')}
              </Btn>
              <Btn onClick={() => input({ op: 'files' })}>
                <FolderOpen size={14} />
                {t('apps.awsControl.console.section_files')}
              </Btn>
              <Btn onClick={() => input({ op: 'key', key: 'alt+Tab' })}>Alt + Tab</Btn>
              <Btn onClick={() => input({ op: 'key', key: 'Escape' })}>Esc</Btn>
              <Btn onClick={() => input({ op: 'up' })}>↑</Btn>
              <Btn onClick={() => input({ op: 'down' })}>↓</Btn>
            </div>
          )}
          <Btn
            type="button"
            disabled={!state.manual || !image}
            aria-label={t('botDesktop.isolated')}
            className="relative grid place-items-center mx-auto border-0 disabled:opacity-100 active:scale-100 aspect-[8/5] w-full max-w-[min(1280px,105vh)] overflow-hidden rounded-md bg-bg-hover p-0 focus-ring-accent"
            onClick={(e) => click(e, 'click')}
            onContextMenu={(e) => click(e, 'right')}
            onLoadCapture={next}
            {...ime.bindComposition<HTMLButtonElement>()}
            onKeyDown={keyboard}
            onPaste={(e) => {
              e.preventDefault()
              input({ op: 'type', text: e.clipboardData.getData('text/plain') })
            }}
          >
            {image ? (
              <img draggable={false} alt={t('botDesktop.isolated')} className="block w-full" src={image} />
            ) : (
              t('settings.secrets.loading')
            )}
            {!state.manual && !state.paused && image && live && (
              <DesktopOverlay name={name} prefs={view.prefs} events={events} clock={clock} area={area} />
            )}
          </Btn>
          <DesktopActivity name={name} {...view} events={events} area={area} clock={clock} live={live} />
        </div>
      )}
      {!compact && (
        <div className="border-t border-border pt-4">
          <a
            className="text-accent hover:underline"
            href="/settings/computer-use"
            target="_blank"
            rel="noreferrer"
          >
            {t('botDesktop.host')}
          </a>
        </div>
      )}
    </div>
  )
}
