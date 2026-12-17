import { Braces, Check, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Btn } from '../components/ui'
import { useFlowDismissal } from './useFlowDismissal'
import { useImeGuard } from '../hooks/useImeGuard'
import { fmtNumber } from '../i18n/format'
import { complete, matching, tokenAt, type EventField, type InputMode, type Range } from './flowCompletion'

type Source = { fields: EventField[] | null; edit: () => void; compact?: boolean }
const EventSource = createContext<Source | null>(null)

export function FlowEventSource({ fields, edit, compact, children }: Source & { children: ReactNode }) {
  return <EventSource.Provider value={{ fields, edit, compact }}>{children}</EventSource.Provider>
}

type Control = HTMLInputElement | HTMLTextAreaElement
type Menu = Range & { browse: boolean; query: string; index: number; closedIndex?: boolean }
type Props = {
  value: string
  mode: InputMode
  change: (value: string) => void
  label: string
  maxLength: number
  rows?: number
  picker?: boolean
  hideLabel?: boolean
  className?: string
}

const types = {
  string: 'flowOps.typeString',
  boolean: 'flowOps.typeBoolean',
  number: 'flowOps.typeNumber',
  object: 'flowOps.typeObject',
  array: 'flowOps.typeArray',
  null: 'flowOps.typeNull',
} as const

const maxVisible = 24

export function FlowVariableField({ value, mode, change, label, rows, maxLength, picker, hideLabel, className }: Props) {
  const { t } = useTranslation()
  const source = useContext(EventSource)
  const id = useId()
  const ime = useImeGuard()
  const listId = id + '-fields'
  const group = useRef<HTMLDivElement>(null)
  const suggestions = useRef<HTMLDivElement>(null)
  const control = useRef<Control | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const caret = useRef<number | null>(null)
  const [menu, show] = useState<Menu | null>(null)
  const [tooLong, warn] = useState(false)
  const fields = source?.fields
  const compact = source?.compact
  const query = menu?.query
  const browse = menu?.browse
  const closedIndex = menu?.closedIndex
  const filtered = useMemo(() =>
    fields && query !== undefined ? matching(fields, query, !!browse, closedIndex) : [], [fields, query, browse, closedIndex])
  const index = menu && menu.index < filtered.length ? menu.index : 0
  const offset = Math.floor(index / maxVisible) * maxVisible
  const entries = filtered.slice(offset, offset + maxVisible)
  const current = filtered[index]
  const optionId = (i: number) => listId + '-' + i
  const active = current && optionId(index)
  const expanded = menu !== null

  const close = useCallback(() => {
    show(null)
    warn(false)
  }, [])
  useFlowDismissal(group, expanded, close, dismiss)

  useLayoutEffect(() => {
    const position = caret.current
    if (position !== null) {
      caret.current = null
      control.current?.focus({ preventScroll: true })
      control.current?.setSelectionRange(position, position)
    }
  }, [value, menu])

  useLayoutEffect(() => {
    if (menu?.browse) search.current?.focus({ preventScroll: true })
  }, [menu?.browse])

  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, current?.path])

  useLayoutEffect(() => {
    if (!expanded) {
      if (control.current === document.activeElement) control.current?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const surface = compact ? group : suggestions
    surface.current?.scrollIntoView?.({ block: 'nearest' })
  }, [expanded, browse, entries.length, compact])

  function open(field: Control, browse: boolean) {
    if (!source) return
    const start = field.selectionStart ?? field.value.length
    const end = field.selectionEnd ?? start
    const match = tokenAt(field.value, start, mode)
    const token = match && match.end >= end && (browse || start === end) ? match : null
    warn(false)
    if (browse) {
      show({ start: token?.start ?? start, end: token?.end ?? end, query: '', index: 0, browse: true })
    } else {
      show(token && { ...token, index: 0, browse: false })
    }
  }

  function movePage(index: number) {
    if (!menu) return
    const input = menu.browse ? search.current : control.current
    input?.focus({ preventScroll: true })
    show({ ...menu, index })
  }

  function choose(path: string) {
    if (!menu) return
    const next = complete(value, path, menu, mode)
    if (next.value.length > maxLength) {
      warn(true)
      return
    }
    caret.current = next.caret
    show(null)
    warn(false)
    change(next.value)
  }

  function dismiss() {
    close()
    control.current?.focus({ preventScroll: true })
  }

  function onKeyDown(e: KeyboardEvent<Control>) {
    if (!source) return
    if ((e.ctrlKey || e.metaKey) && e.key === ' ' && control.current) {
      if (!ime.claimKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      const input = control.current
      open(input, input.selectionStart !== input.selectionEnd || !tokenAt(input.value, input.selectionStart ?? 0, mode))
      return
    }
    if (!menu) return
    if (e.key === 'Escape') {
      if (!ime.claimKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      dismiss()
      return
    }
    if (!current) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.stopPropagation()
      if (ime.claimEnter(e)) choose(current.path)
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (!ime.claimKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowUp' ? -1 : 1
      show({ ...menu, index: (index + delta + filtered.length) % filtered.length })
    } else if (e.key === 'Tab' && !e.shiftKey && !menu.browse) {
      if (!ime.claimKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      choose(current.path)
    }
  }

  const attrs = {
    ...ime.bindComposition<Control>(),
    id,
    value,
    maxLength,
    ref: (node: Control | null) => { control.current = node },
    spellCheck: mode === 'text',
    autoComplete: 'off',
    autoCapitalize: mode === 'text' ? 'sentences' : 'off',
    'aria-label': label,
    'aria-autocomplete': 'list' as const,
    'aria-controls': menu ? listId : undefined,
    'aria-activedescendant': !menu?.browse ? active : undefined,
    className: className ?? 'rounded-lg border border-border bg-bg px-3 py-2 text-sm w-full min-w-0 focus:border-accent',
    onKeyDown,
    onChange: (e: ChangeEvent<Control>) => {
      change(e.currentTarget.value)
      open(e.currentTarget, false)
    },
    onClick: (e: React.MouseEvent<Control>) => open(e.currentTarget, false),
    onKeyUp: (e: KeyboardEvent<Control>) => {
      if (ime.isComposing(e)) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
        open(e.currentTarget, false)
      }
    },
  }
  const edit = source && <Btn onClick={source.edit} className="px-1 py-1 text-accent border-transparent">{t('flowOps.editSample')}</Btn>
  return (
    <div ref={group} data-flow-suggestions={expanded || undefined} className="min-w-0 grid gap-2">
      {!hideLabel && <label htmlFor={id}>{label}</label>}
      {rows ? <textarea {...attrs} rows={compact && expanded ? Math.min(3, rows) : rows} /> : <input {...attrs} />}
      {picker && source && (
        <div className="flex flex-wrap gap-1 items-center justify-between">
          <Btn onClick={() => {
            if (menu?.browse) dismiss()
            else if (control.current) open(control.current, true)
          }} aria-expanded={!!menu?.browse}>
            <Braces size={15} />{t('flowOps.insertField')}
          </Btn>
          {edit}
        </div>
      )}
      {menu && source && (
        <div ref={suggestions} className="min-w-0 grid gap-1 rounded-lg bg-card border border-border-strong p-1.5 shadow-sm">
          <div className="flex items-center justify-between gap-1 px-1">
            {menu.browse ? (
              <>
                <Search size={15} className="shrink-0 text-muted" />
                <input ref={search} {...ime.bindComposition<HTMLInputElement>()} type="search" className="flex-1 min-w-0 p-1.5 bg-transparent text-sm"
                  aria-label={t('flowOps.searchFields')} placeholder={t('flowOps.searchFields')}
                  aria-autocomplete="list" aria-activedescendant={active} aria-controls={listId}
                  value={menu.query} onKeyDown={onKeyDown}
                  onChange={(event) => show({ ...menu, query: event.target.value, index: 0 })} />
              </>
            ) : <strong className="py-1 text-muted">{t('flowOps.eventFields')}</strong>}
            <Btn className="border-transparent p-1" aria-label={t('flowOps.closeFields')} onClick={dismiss}><X size={15} /></Btn>
          </div>
          {tooLong && <p role="alert" className="px-2 py-1 text-warn-text">{t('flowOps.tooLongValue')}</p>}
          {!entries.length && <p role="status" className="p-2 text-muted">{t(fields ? 'flowOps.noFields' : 'flowOps.invalidSample')}</p>}
          <div role="listbox" id={listId} aria-label={t('flowOps.eventFields')}
            className={'overflow-y-auto overscroll-contain grid min-w-0 ' + (compact ? 'max-h-28' : 'max-h-56')}>
            {entries.map(({ path, type, preview }, i) => (
              <Btn key={path} role="option" tabIndex={-1} aria-selected={index === offset + i} id={optionId(offset + i)}
                aria-posinset={offset + i + 1} aria-setsize={filtered.length}
                className={'grid gap-1 w-full min-w-0 text-left p-2 border-transparent ' + (index === offset + i ? 'bg-accent-subtle' : '')}
                onMouseDown={(event) => event.preventDefault()} onClick={() => choose(path)}>
                <span className="flex gap-1 items-center min-w-0">
                  <code className="break-all font-mono">{path}</code>
                  {index === offset + i && <Check size={14} className="shrink-0 text-accent ml-auto" />}
                </span>
                <span className="truncate font-normal text-muted">
                  {t(types[type])}{preview !== undefined && preview !== '' && ' · ' + (typeof preview === 'number' ? fmtNumber(preview) : String(preview))}
                </span>
              </Btn>
            ))}
          </div>
          {filtered.length > maxVisible && (
            <div className="flex gap-1 items-center justify-between text-muted">
              <Btn aria-label={t('flowOps.previousFields')} disabled={!offset} onClick={() => movePage(offset - maxVisible)}>
                <ChevronLeft size={15} />
              </Btn>
              <span role="status" className="tabular-nums">
                {fmtNumber(offset + 1)}–{fmtNumber(offset + entries.length)} / {fmtNumber(filtered.length)}
              </span>
              <Btn aria-label={t('flowOps.nextFields')} disabled={offset + maxVisible >= filtered.length} onClick={() => movePage(offset + maxVisible)}>
                <ChevronRight size={15} />
              </Btn>
            </div>
          )}
          {!picker && edit}
        </div>
      )}
    </div>
  )
}
