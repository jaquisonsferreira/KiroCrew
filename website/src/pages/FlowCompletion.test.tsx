import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { EventFlow } from '../api/client/config'
import { Editor, newFlow } from './EventFlows'

afterEach(() => vi.restoreAllMocks())

const example = {
  customer: { name: 'Helena', number: 12, active: true },
  items: [{ product: 'Livro', units: 3 }],
  contact: { 'display-name': 'Davi' },
}

function open(sample = JSON.stringify(example), template = '{}') {
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({
    bots: {}, flows: [], runs: [], errors: {}, enabled: true,
    status: 'queued', simulation: { turns: 0, approvals: 0, seconds: 0, unresolved: 0 }, trace: [],
  })
  const draft: EventFlow = {
    ...newFlow(''), source: 'manual', name: 'Triage', event: '',
    steps: [{ kind: 'transform', arguments: template }],
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Editor initial={draft} bots={{}} onBack={vi.fn()} onSave={vi.fn()} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Test' }))
  fireEvent.change(screen.getByLabelText('Sample event'), { target: { value: sample } })
  fireEvent.click(screen.getByRole('button', { name: /^Transform JSON/ }))
  return { request, field: screen.getByLabelText<HTMLTextAreaElement>('JSON template') }
}

function enter(field: HTMLTextAreaElement, text: string) {
  const caret = text.indexOf('|')
  field.focus()
  fireEvent.change(field, { target: { value: text.replace('|', ''), selectionStart: caret, selectionEnd: caret } })
}

it('completes a partial event path in place and passes exactly that template to simulation', async () => {
  const { field, request } = open()
  enter(field, '{"owner":"{{event.customer.na|}}","keep":42}')
  const option = screen.getByRole('option', { name: /event.customer.name/ })
  expect(option.textContent).toContain('Helena')
  expect(field.getAttribute('aria-activedescendant')).toBe(option.id)
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ owner: '{{event.customer.name}}', keep: 42 })
  expect(field.value.slice(field.selectionStart)).toBe('","keep":42}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Test' }))
  fireEvent.click(screen.getByRole('button', { name: 'Simulate flow' }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(request.mock.calls[0][0]).toMatchObject({
    op: 'preview', sample: example, flow: { steps: [{ kind: 'transform', arguments: field.value }] },
  })
})

it('inserts quoted variables for JSON values and keeps array indices compatible with the runtime', () => {
  const { field } = open()
  enter(field, '{"count":event.items.0.u|}')
  fireEvent.click(screen.getByRole('option', { name: /event.items.0.units/ }))
  expect(JSON.parse(field.value)).toEqual({ count: '{{event.items.0.units}}' })
  enter(field, '{"user":"prefix {{ event.contact.dis|}}!"}')
  fireEvent.keyDown(field, { key: 'Tab' })
  expect(JSON.parse(field.value)).toEqual({ user: 'prefix {{event.contact.display-name}}!' })
  expect(document.activeElement).toBe(field)
})

it('cycles through alternatives, leaves edits intact on escape and ignores composing input', () => {
  const { field } = open()
  enter(field, '{"value":"{{event.customer.|"}')
  expect(screen.getAllByRole('option')).toHaveLength(3)
  const original = field.value
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  expect(field.value).toBe(original)
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('event.customer.number')
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(field.value).toBe(original)
  fireEvent.keyDown(field, { key: ' ', ctrlKey: true })
  fireEvent.keyDown(field, { key: 'ArrowUp' })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ value: '{{event.customer.active}}' })
})

it('browses sample fields by name and adds a property without overwriting an existing one', () => {
  const { field } = open(undefined, '{"name":"fixed"}')
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search fields' }), { target: { value: 'customer.name' } })
  fireEvent.click(screen.getByRole('option', { name: /event.customer.name/ }))
  expect(JSON.parse(field.value)).toEqual({ name: 'fixed', name_2: '{{event.customer.name}}' })
})

it('replaces stale suggestions after editing the sample and does not preview credential fields', () => {
  const { field } = open()
  enter(field, '{"value":"{{event.|"}')
  expect(screen.getByRole('option', { name: /event.customer.name/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit sample' }))
  fireEvent.change(screen.getByLabelText('Sample event'), { target: { value: '{"task":{"title":"Agenda","token":"do-not-display"}}' } })
  fireEvent.click(screen.getByRole('button', { name: /Back to step/ }))
  const next = screen.getByLabelText('JSON template')
  fireEvent.keyDown(next, { key: ' ', ctrlKey: true })
  const list = screen.getByRole('listbox')
  expect(list.textContent).toContain('event.task.title')
  expect(list.textContent).not.toContain('event.customer')
  expect(list.textContent).not.toContain('do-not-display')
})

it('keeps typing usable for an invalid sample and offers a way to repair it', () => {
  const { field, request } = open('{')
  enter(field, '{"name":"{{event.|"}')
  expect(screen.getByText('Check the sample JSON')).toBeTruthy()
  expect(screen.queryByRole('option')).toBeNull()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit sample' }))
  expect(screen.getByDisplayValue('{')).toBeTruthy()
})

it('allows clearing the sample while editing without restoring the default on every keystroke', () => {
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Edit sample' }))
  const sample = screen.getByLabelText<HTMLTextAreaElement>('Sample event')
  fireEvent.change(sample, { target: { value: '' } })
  expect(sample.value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: /Back to step/ }))
  fireEvent.keyDown(screen.getByLabelText('JSON template'), { key: ' ', ctrlKey: true })
  expect(screen.getByText('Check the sample JSON')).toBeTruthy()
})

const lastRun = {
  id: 8, flow: 'events', revision: 'v2', created: 4,
  status: 'completed', step: 1, result: '', ref: 'sample',
  nodes: { 2: { status: 'completed' } },
}

function openSaved(eventShape: Record<string, unknown> | null) {
  const draft: EventFlow = {
    ...newFlow(''), id: 'events', revision: 'v2', source: 'manual', name: 'Triage', event: '',
    steps: [{ kind: 'transform', arguments: '{}' }],
  }
  const data = {
    bots: {}, flows: [draft], errors: {}, enabled: true,
    runs: [
      { ...lastRun, id: 10, revision: 'v3' },
      { ...lastRun, id: 9, flow: 'unrelated' },
      lastRun,
    ],
  }
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ ...data, eventShape })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Editor initial={draft} data={data} bots={{}} onBack={vi.fn()} onSave={vi.fn()} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: /^Transform JSON/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit sample' }))
  expect(request).not.toHaveBeenCalled()
  const sample = screen.getByLabelText<HTMLTextAreaElement>('Sample event')
  fireEvent.change(sample, { target: { value: '{"scratch":2}' } })
  fireEvent.click(screen.getByRole('button', { name: 'Load fields from last event' }))
  return { request, sample }
}

it('previews the structure for this revision on demand and uses it only after selection', async () => {
  const shape = { items: [{ amount: 0, name: '' }] }
  const { request, sample } = openSaved(shape)
  const apply = await screen.findByRole('button', { name: 'Use as sample' })
  expect(request).toHaveBeenCalledExactlyOnceWith({ op: 'eventShape', run: 8 })
  expect(sample.value).toBe('{"scratch":2}')
  fireEvent.click(apply)
  expect(JSON.parse(sample.value)).toEqual(shape)
  fireEvent.click(screen.getByRole('button', { name: /Back to step/ }))
  const field = screen.getByLabelText<HTMLTextAreaElement>('JSON template')
  enter(field, '{"value":event.items.0.am|}')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ value: '{{event.items.0.amount}}' })
  expect(request).toHaveBeenCalledTimes(1)
})

it('preserves the custom sample if the historical record cannot supply a complete shape', async () => {
  const { sample } = openSaved(null)
  expect(await screen.findByText('No complete event available')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Use as sample' })).toBeNull()
  expect(sample.value).toBe('{"scratch":2}')
})
