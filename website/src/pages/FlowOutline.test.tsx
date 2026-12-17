import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { EventFlow } from '../api/client/config'
import * as viewport from '../hooks/useIsMobile'
import { Editor, newFlow } from './EventFlows'

afterEach(() => vi.restoreAllMocks())

function open(narrow: boolean, flow: EventFlow) {
  vi.spyOn(viewport, 'useIsNarrowViewport').mockReturnValue(narrow)
  const save = vi.fn().mockResolvedValue({ flow })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Editor initial={flow} bots={{}} onBack={vi.fn()} onSave={save} />
    </QueryClientProvider>,
  )
  return save
}

const manual: EventFlow = {
  ...newFlow(''), source: 'manual', name: 'Triage', event: '',
  steps: [{ kind: 'approval', prompt: 'Check the request' }],
}

it('opens an editable list on narrow screens and preserves the draft when switching views', async () => {
  const save = open(true, manual)
  const steps = screen.getByRole('list', { name: 'Workflow steps' })
  fireEvent.click(within(steps).getByRole('button', { name: /Human approval/ }))
  const prompt = screen.getByDisplayValue('Check the request')
  fireEvent.change(prompt, { target: { value: 'Check the details' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show board' }))
  expect(screen.getByRole('button', { name: 'Fit workflow' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show steps' }))
  expect(screen.getByDisplayValue('Check the details')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0].steps).toEqual([{ kind: 'approval', prompt: 'Check the details' }])
})

it('adds a data step without requiring a bot or losing the existing graph', async () => {
  const save = open(false, manual)
  expect(screen.getByRole('button', { name: 'Fit workflow' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show steps' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add step' }))
  fireEvent.click(screen.getByRole('button', { name: 'Transform JSON' }))
  const steps = screen.getByRole('list', { name: 'Workflow steps' })
  expect(within(steps).getAllByRole('listitem')).toHaveLength(4)
  expect(within(steps).getByRole('button', { name: /Transform JSON/ }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0].steps[1].kind).toBe('transform')
  expect(save.mock.calls[0][0].canvas.parents).toEqual([1, 2])
})

it.each([
  ['manual', '', 'event.id'],
  ['github', 'issue.opened', 'event.issue.title'],
  ['githubApp', 'pr.opened', 'event.pull_request.title'],
  ['schedule', '', 'event.scheduled_at'],
] as const)('starts with an available field for %s %s', (source, event, path) => {
  open(true, { ...manual, source, event })
  fireEvent.click(screen.getByRole('button', { name: 'Add step' }))
  fireEvent.click(screen.getByRole('button', { name: 'Transform JSON' }))
  const template = screen.getByLabelText<HTMLTextAreaElement>('JSON template')
  expect(JSON.parse(template.value)).toEqual({ value: '{{' + path + '}}' })
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  expect(screen.getByRole('listbox').textContent).toContain(path)
})

it('keeps the template and suggestions together as a phone keyboard opens and closes', () => {
  const view = Object.assign(new EventTarget(), { height: 850, offsetTop: 0, scale: 1 })
  vi.stubGlobal('visualViewport', view)
  onTestFinished(() => vi.unstubAllGlobals())
  const resize = (height: number, offsetTop: number) => act(() => {
    Object.assign(view, { height, offsetTop })
    view.dispatchEvent(new Event('resize'))
  })
  open(true, { ...manual, steps: [{ kind: 'transform', arguments: '{}' }] })
  fireEvent.click(screen.getByRole('button', { name: /Transform JSON/ }))
  const template = screen.getByLabelText<HTMLTextAreaElement>('JSON template')
  const rows = Number(template.rows)
  template.focus()
  resize(399, 12)
  fireEvent.change(template, { target: { value: '{"key":"event."}', selectionStart: 14, selectionEnd: 14 } })
  expect(screen.getByRole('listbox')).toBeInTheDocument()
  expect(template).toHaveFocus()
  expect(Number(template.rows)).toBeLessThan(rows)
  fireEvent.keyDown(template, { key: 'ArrowDown' })
  fireEvent.keyDown(template, { key: 'Enter' })
  expect(template).toHaveFocus()
  expect(JSON.parse(template.value)).toEqual({ key: '{{event.id}}' })
  expect(Number(template.rows)).toBe(rows)
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  expect(Number(template.rows)).toBeLessThan(rows)
  resize(850, 0)
  expect(screen.getByRole('searchbox')).toHaveFocus()
  expect(Number(template.rows)).toBe(rows)
})

it('gives a narrow editor the whole panel and restores the list with its changes', () => {
  open(true, manual)
  const outline = () => screen.queryByRole('list', { name: 'Workflow steps' })
  const details = () => screen.queryByRole('complementary')
  expect(details()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Human approval/ }))
  expect(outline()).toBeNull()
  fireEvent.change(screen.getByDisplayValue('Check the request'), { target: { value: 'Check receipt' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show steps' }))
  expect(details()).toBeNull()
  expect(outline()?.textContent).toContain('Check receipt')
  fireEvent.click(screen.getByRole('button', { name: 'Test' }))
  expect(outline()).toBeNull()
  expect(screen.getByLabelText('Sample event')).toBeTruthy()
})

it('offers the same step picker directly on the board without a bot', () => {
  open(false, manual)
  fireEvent.click(screen.getByRole('button', { name: 'Add step' }))
  fireEvent.click(screen.getByRole('button', { name: 'Transform JSON' }))
  expect(screen.getByLabelText('JSON template')).toBeTruthy()
})

it('adds a branch from a specific step while editing on a narrow viewport', async () => {
  const save = open(true, { ...manual, steps: [...manual.steps, { kind: 'wait', seconds: 30 }] })
  fireEvent.click(screen.getByRole('button', { name: /Human approval/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Add step' }))
  fireEvent.click(screen.getByRole('button', { name: 'Transform JSON' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(save.mock.calls[0][0].canvas.parents).toEqual([1, 2, 2])
})
