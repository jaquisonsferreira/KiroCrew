import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow, FlowStep, FlowSchema, EventFlowResponse } from '../api/client/config'
import SimpleSelect from '../components/SimpleSelect'
import { useConfirm } from '../components/ConfirmDialog'

const field = 'w-full border border-border bg-bg rounded-lg px-2 py-2 text-sm'
const button = 'border border-border rounded-lg px-3 py-2 hover:bg-accent-subtle disabled:opacity-40'
type Values = Record<string, unknown>
function object(value: unknown): Values {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Values) : {}
}
function FormValue({
  name,
  schema,
  value,
  change,
  depth,
  variables,
}: {
  name: string
  schema: FlowSchema
  value: unknown
  change: (v: unknown) => void
  variables?: boolean
  depth: number
}) {
  const { t } = useTranslation()
  const actual = schema.anyOf?.find((s) => s.type !== 'null') || schema
  const type = actual.type
  const choices = actual.enum || (type === 'boolean' ? [true, false] : [])
  if (depth > 8) return <span>{t('flows.advancedArgs')}</span>
  if (type === 'object' || actual.properties)
    return <FlowForm variables={variables} schema={actual} values={object(value)} change={change} depth={depth + 1} />
  if (type === 'array') {
    const values: unknown[] = Array.isArray(value) ? value : []
    return (
      <div className="grid gap-2">
        {values.map((v, i) => (
          <div key={i} className="grid gap-1">
            <FormValue
              variables={variables}
              name={name + ' ' + (i + 1)}
              schema={actual.items || {}}
              value={v}
              depth={depth + 1}
              change={(next) => change(values.map((x, j) => (i === j ? next : x)))}
            />
            <button className={button} onClick={() => change(values.filter((_, j) => j !== i))}>
              {t('flows.remove')}
            </button>
          </div>
        ))}
        <button className={button} onClick={() => change([...values, ''])}>
          {t('flows.addValue')}
        </button>
      </div>
    )
  }
  if (choices.length)
    return (
      <SimpleSelect
        aria-label={name}
        options={['', ...choices.map(String)]}
        optionLabels={['—', ...choices.map(String)]}
        value={String(value ?? '')}
        onChange={(v) => change(choices.find((c) => String(c) === v))}
      />
    )
  const number = type === 'integer' || type === 'number'
  return (
    <input
      className={field}
      aria-label={name}
      type={number ? 'number' : 'text'}
      step={type === 'integer' ? 1 : 'any'}
      value={String(value ?? '')}
      placeholder={String(actual.default ?? '')}
      onChange={(e) => change(e.target.value === '' ? undefined : number ? Number(e.target.value) : e.target.value)}
    />
  )
}
export function FlowForm({
  schema,
  values,
  change,
  depth = 0,
  variables = false,
}: {
  schema: FlowSchema
  values: Values
  change: (v: Values) => void
  variables?: boolean
  depth?: number
}) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-3">
      {Object.entries(schema.properties || {}).map(([name, spec]) => {
        if (!spec || typeof spec !== 'object' || ['__proto__', 'prototype', 'constructor'].includes(name)) return null
        const value = values[name]
        const bound = variables && typeof value === 'string' && value.startsWith('{{') && value.endsWith('}}')
        return (
          <div key={name} className="grid gap-1 min-w-0 border-l border-border pl-2">
            <strong className="text-xs break-words">
              {spec.title || name}
              {Array.isArray(schema.required) && schema.required.includes(name) ? ' *' : ''}
            </strong>
            {spec.description && <p className="text-xs text-muted break-words">{spec.description}</p>}
            {variables && (
              <button
                className="justify-self-start text-xs text-accent"
                onClick={() => change({ ...values, [name]: bound ? undefined : '{{previous}}' })}
              >
                {t(bound ? 'flows.fixedValue' : 'flows.bindVariable')}
              </button>
            )}
            {bound ? (
              <input
                className={field}
                aria-label={name}
                value={value.slice(2, -2)}
                onChange={(e) => change({ ...values, [name]: '{{' + e.target.value + '}}' })}
              />
            ) : (
              <FormValue
                variables={variables}
                name={name}
                schema={spec}
                value={values[name]}
                depth={depth}
                change={(value) => {
                  const next = { ...values, [name]: value }
                  if (value === undefined) delete next[name]
                  change(next)
                }}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

export function ActionFields({ step, change }: { step: FlowStep; change: (args: string) => void }) {
  const { t } = useTranslation()
  const [schema, set] = useState<FlowSchema>()
  const [failed, fail] = useState(false)
  const { app, account, bot, tool } = step
  useEffect(() => {
    let live = true
    if (!account || !tool) return
    api
      .eventFlows({ op: 'actionSchema', step: { app, account, bot, tool } })
      .then((r) => {
        if (live) set(r.schema)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [app, account, bot, tool])
  let values: Values | undefined
  try {
    const data: unknown = JSON.parse(step.arguments || '{}')
    if (data && typeof data === 'object' && !Array.isArray(data)) values = object(data)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return (
    <>
      {failed && <p role="alert">{t('flows.schemaError')}</p>}
      {schema && values && (
        <FlowForm variables schema={schema} values={values} change={(next) => change(JSON.stringify(next))} />
      )}
      <details open={!values || failed || !schema?.properties}>
        <summary className="cursor-pointer text-xs text-muted">{t('flows.advancedArgs')}</summary>
        <label>
          {t('flows.arguments')}
          <textarea
            className={field + ' font-mono'}
            rows={6}
            maxLength={16000}
            value={step.arguments}
            onChange={(e) => change(e.target.value)}
          />
        </label>
      </details>
    </>
  )
}

export function TriggerFields({
  flow,
  dirty,
  update,
}: {
  flow: EventFlow
  dirty: boolean
  update: (patch: Partial<EventFlow>) => void
}) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const [triggers, set] = useState<EventFlowResponse['triggers']>()
  const [subscribed, subscribe] = useState(false)
  const [status, notice] = useState('')
  const [config, edit] = useState<Values>({})
  const [busy, lock] = useState(false)
  useEffect(() => {
    let live = true
    if (!flow.triggerAccount) return
    api
      .eventFlows({ op: 'triggerTypes', account: flow.triggerAccount })
      .then((r) => {
        if (live) {
          set(r.triggers)
          subscribe(!!r.subscribed)
        }
      })
      .catch(() => {
        if (live) notice('schemaError')
      })
    return () => {
      live = false
    }
  }, [flow.triggerAccount])
  const current = triggers?.find((r) => r.slug === flow.event)
  const op = subscribed ? 'configureTrigger' : 'subscribe'
  return (
    <>
      {confirmDialog}
      {triggers?.length ? (
        <label>
          {t('flows.type')}
          <SimpleSelect
            aria-label={t('flows.type')}
            options={triggers.map((r) => r.slug)}
            optionLabels={triggers.map((r) => r.name)}
            value={flow.event}
            onChange={(event) => {
              update({ event })
              edit({})
              notice('')
            }}
          />
        </label>
      ) : (
        <label>
          {t('flows.type')}
          <input className={field} value={flow.event} onChange={(e) => update({ event: e.target.value })} />
        </label>
      )}
      {current && (
        <>
          <FlowForm
            schema={current.schema}
            values={config}
            change={(v) => {
              edit(v)
              notice('')
            }}
          />
          <p className="text-xs text-muted">{t('flows.triggerSetup')}</p>
          <button
            className={button}
            disabled={!flow.id || dirty || flow.active || busy}
            onClick={async () => {
              if (!(await confirm({ title: t('flows.' + op + 'Confirm'), confirmLabel: t('flows.' + op) }))) return
              lock(true)
              try {
                await api.eventFlows({ op, id: flow.id, revision: flow.revision, config })
                subscribe(true)
                notice(subscribed ? 'configuredTrigger' : 'subscribed')
              } catch {
                notice('triggerError')
              } finally {
                lock(false)
              }
            }}
          >
            {t('flows.' + op)}
          </button>
        </>
      )}
      {status && <p role="status">{t('flows.' + status)}</p>}
    </>
  )
}
