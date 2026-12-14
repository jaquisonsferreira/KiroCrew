import { useEffect, useRef, useState } from 'react'
import { History, MousePointer2, SlidersHorizontal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DesktopAction, DesktopWindow, Quality } from './useDesktopFeed'
import { Btn } from '../ui'
import SimpleSelect from '../SimpleSelect'

const defaults = {
  cursor: true,
  motion: true,
  highlight: true,
  pulse: true,
  activity: true,
  quality: 'auto' as Quality,
}
type Prefs = typeof defaults

export function useDesktopPreferences(name: string) {
  const key = 'kirocrew.desktop.view.' + name
  const [prefs, save] = useState<Prefs>(() => {
    try {
      const data = JSON.parse(localStorage.getItem(key) || '{}') as Partial<Prefs>
      if (!data || !['auto', 'eco', 'smooth'].includes(data.quality ?? 'auto')) return defaults
      return { ...defaults, ...data }
    } catch {
      return defaults
    }
  })
  const [error, setError] = useState(false)
  function update(patch: Partial<Prefs>) {
    const next = { ...prefs, ...patch }
    save(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setError(false)
    } catch {
      setError(true)
    }
  }
  return { prefs, update, error }
}

type OverlayProps = {
  name: string
  prefs: Prefs
  area: DesktopWindow | null
  events: DesktopAction[]
  clock: number
}

function Pointer({ point, name, prefs }: { point: DesktopAction; name: string; prefs: Prefs }) {
  const ref = useRef<HTMLSpanElement>(null)
  const pulse = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || point.x === undefined || point.y === undefined) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const box = el.parentElement?.getBoundingClientRect()
    if (!box?.width) return
    const rect = el.getBoundingClientRect()
    const x = (point.x / 1280) * 100,
      y = (point.y / 800) * 100
    const fromX = ((rect.left - box.left) / box.width) * 100,
      fromY = ((rect.top - box.top) / box.height) * 100
    const distance = Math.hypot((x - fromX) * 12.8, (y - fromY) * 8)
    const duration =
      !reduced && prefs.motion && el.style.left && distance > 1 ? Math.min(680, 120 + distance * 0.44) : 0
    el.getAnimations().forEach((a) => a.cancel())
    el.style.left = x + '%'
    el.style.top = y + '%'
    if (duration) {
      el.animate(
        [
          { left: fromX + '%', top: fromY + '%' },
          { left: (fromX + x) / 2 + '%', top: Math.max(0, (fromY + y) / 2 - Math.min(6, distance / 160)) + '%' },
          { left: x + '%', top: y + '%' },
        ],
        { duration, easing: 'cubic-bezier(.4,0,.25,1)' },
      )
    }
    if (!reduced && prefs.pulse && ['click', 'right', 'double'].includes(point.op)) {
      pulse.current?.animate(
        [
          { transform: 'scale(.35)', opacity: 1 },
          { transform: 'scale(1.7)', opacity: 0 },
        ],
        { duration: 320, delay: duration, iterations: point.op === 'double' ? 2 : 1 },
      )
    }
  }, [point.id, point.op, point.x, point.y, prefs.motion, prefs.pulse])
  return (
    <span ref={ref} className="absolute h-0 w-0">
      <span
        ref={pulse}
        className="absolute -left-3 -top-3 size-6 rounded-full border-2 border-accent bg-accent-subtle opacity-0"
      />
      <MousePointer2 size={23} className="absolute -left-1 -top-1 fill-accent text-accent-fg drop-shadow-md" />
      <span
        className={
          'absolute top-4 max-w-28 truncate rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-fg ' +
          ((point.x ?? 0) > 920 ? 'right-1' : 'left-4')
        }
      >
        {name}
      </span>
    </span>
  )
}

export function DesktopOverlay({ name, prefs, area, events, clock }: OverlayProps) {
  const last = events.at(-1)
  if (!last || last.manual || clock - last.at > 60000) return null
  const point = events
    .slice()
    .reverse()
    .find((event) => event.manual || event.x !== undefined)
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {area && prefs.highlight && (
        <span
          className="absolute rounded-md border-2 border-accent"
          style={{
            left: area.x / 12.8 + '%',
            top: area.y / 8 + '%',
            width: area.width / 12.8 + '%',
            height: area.height / 8 + '%',
            boxShadow: 'inset 0 0 20px var(--color-accent-glow)',
          }}
        />
      )}
      {prefs.cursor && point && !point.manual && clock - point.at <= 15000 && (
        <Pointer name={name} point={point} prefs={prefs} />
      )}
    </span>
  )
}

export function DesktopActivity({
  events,
  area,
  clock,
  prefs,
  update,
  error,
  live,
  name,
}: OverlayProps & ReturnType<typeof useDesktopPreferences> & { live: boolean }) {
  const { t, i18n } = useTranslation()
  const [open, show] = useState<'view' | 'log' | null>(null)
  const last = events.at(-1)
  function label(op: string) {
    switch (op) {
      case 'terminal':
        return t('app.terminal')
      case 'browser':
        return 'Firefox'
      case 'files':
        return t('apps.awsControl.console.section_files')
      case 'move':
        return t('botDesktop.move')
      case 'key':
      case 'type':
        return t('botDesktop.typing')
      case 'up':
      case 'down':
        return t('pages.chat.browserLiveStage.op_scroll')
      case 'screen':
        return t('botDesktop.screen')
      case 'click':
      case 'double':
      case 'right':
        return t('pages.chat.browserLiveStage.op_click')
      default:
        return t('pages.schedulePage.ready')
    }
  }
  const choices = {
    cursor: t('botDesktop.cursor'),
    motion: t('botDesktop.motion'),
    highlight: t('botDesktop.highlight'),
    pulse: t('botDesktop.pulse'),
    activity: t('pages.artifactDetailPage.activity'),
  }
  const modes: Quality[] = ['auto', 'smooth', 'eco']
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="mr-auto flex min-w-0 items-center gap-2 text-muted">
          <span className={'size-2 shrink-0 rounded-full ' + (live ? 'bg-accent' : 'bg-muted')} />
          {prefs.activity && last && clock - last.at < 5000
            ? label(last.op)
            : live
              ? t('pages.artifactDetailPage.live')
              : t('botDesktop.still')}
          {prefs.activity && area && area.app !== 'other' && ' · ' + label(area.app)}
        </span>
        <Btn
          aria-label={t('pages.membersPage.sort_recent')}
          aria-expanded={open === 'log'}
          onClick={() => show(open === 'log' ? null : 'log')}
        >
          <History size={15} />
        </Btn>
        <Btn
          aria-label={t('botDesktop.display')}
          aria-expanded={open === 'view'}
          onClick={() => show(open === 'view' ? null : 'view')}
        >
          <SlidersHorizontal size={15} />
        </Btn>
      </div>
      {open === 'log' && (
        <div className="grid max-h-44 gap-2 overflow-y-auto rounded-lg bg-bg-hover p-3 text-xs">
          <strong>{t('pages.membersPage.sort_recent')}</strong>
          {!events.length && <span>{t('pages.schedulePage.ready')}</span>}
          {events
            .slice()
            .reverse()
            .map((event) => (
              <div key={event.id} className="flex gap-3">
                <time className="text-muted">{new Date(event.at).toLocaleTimeString(i18n.language)}</time>
                <span className="truncate">{event.manual ? t('components.globalChatSearch.role_you') : name}</span>
                <span className="ml-auto">{label(event.op)}</span>
              </div>
            ))}
        </div>
      )}
      {open === 'view' && (
        <div className="grid gap-3 rounded-lg bg-bg-hover p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>{t('botDesktop.display')}</strong>
            <SimpleSelect
              aria-label={t('botDesktop.display')}
              options={modes}
              optionLabels={[
                t('apps.mochi.settingsPanel.language_auto'),
                t('botDesktop.smooth'),
                t('botDesktop.eco'),
              ]}
              value={prefs.quality}
              onChange={(v) => {
                const quality = modes.find((m) => m === v)
                if (quality) update({ quality })
              }}
            />
          </div>
          {(Object.keys(choices) as (keyof typeof choices)[]).map((key) => (
            <label key={key} className="flex items-center gap-2">
              <input
                aria-label={choices[key]}
                type="checkbox"
                className="accent-accent"
                checked={prefs[key]}
                onChange={(e) => update({ [key]: e.target.checked })}
              />
              {choices[key]}
            </label>
          ))}
          {error && <span role="alert">{t('botDesktop.error')}</span>}
        </div>
      )}
    </div>
  )
}
