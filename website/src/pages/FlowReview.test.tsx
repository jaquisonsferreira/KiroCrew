import { it, expect, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { api } from '../api/client'
import { BotFlows } from './members/BotFlows'
import EventFlows, { Editor, newFlow } from './EventFlows'
import { newSketch } from './sketch'
import type { EventFlowResponse } from '../api/client/config'

vi.mock('../lib/basePath', async (importOriginal) => {
  const base = await importOriginal<typeof import('../lib/basePath')>()
  return { ...base, withBase: (path: string) => base.withBase(path, '/proxy/kirocrew') }
})
vi.mock('../components/ErrorNotice', () => ({
  default: ({ message, askAgent }: { message: string; askAgent?: boolean }) => (
    <div data-testid="notice" data-agent={!!askAgent}>
      {message}
    </div>
  ),
}))
vi.mock('./useFlowUpdates', async (importOriginal) => {
  const updates = await importOriginal<typeof import('./useFlowUpdates')>()
  return { ...updates, useFlowUpdates: () => undefined }
})

afterEach(() => vi.restoreAllMocks())
const data = { bots: { mate: 'Atlas' }, flows: [], errors: {}, enabled: true, runs: [] }
function renderLists() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BotFlows name="Atlas" />
        <BotFlows name="Atlas" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}
it('labels the workflow sections and keeps the delete action tied to the full workflow name', async () => {
  vi.spyOn(api, 'members').mockResolvedValue({ members: [] })
  const name = 'Conferência de pedidos enviados pelo atendimento'
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({
    ...data,
    flows: [
      { ...newFlow('mate'), id: 'recent', name, revision: '1' },
      { ...newFlow('mate'), id: 'older', name: 'Outros pedidos', revision: '2' },
    ],
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><EventFlows /></MemoryRouter></QueryClientProvider>)
  await screen.findByText(name)
  const sections = screen.getByRole('navigation', { name: 'Workflows' })
  expect(within(sections).getAllByRole('button').map((button) => button.textContent)).toEqual([
    'My workflows', 'Operations', 'Usage and costs', 'Activity',
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Delete', description: name }))
  const dialog = await screen.findByRole('dialog', { name: 'Delete' })
  expect(within(dialog).getByText('Delete this workflow and its history?')).toBeTruthy()
  expect(within(dialog).getByText(name)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'remove' }))
})

it('identifies a manual workflow once and matches its pending run between operations and activity', async () => {
  vi.spyOn(api, 'members').mockResolvedValue({ members: [] })
  const name = 'Revisar pagamentos'
  vi.spyOn(api, 'eventFlows').mockResolvedValue({
    ...data,
    flows: [{ ...newFlow('mate'), source: 'manual', event: '', name, id: 'invoice', revision: '2' }],
    runs: [{ id: 71, flow: 'invoice', revision: '2', step: 1, created: 1776600000, ref: 'manual', status: 'approval', result: '' }],
    operations: { attention: [71], bots: {} },
  })
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><EventFlows /></MemoryRouter></QueryClientProvider>)
  const flow = await screen.findByRole('button', { name: /Revisar pagamentos/ })
  expect(flow.textContent).not.toContain('Manual →')
  expect(screen.getByText('Manual')).toBeTruthy()
  for (const section of ['Operations', 'Activity']) {
    fireEvent.click(screen.getByRole('button', { name: section }))
    const summary = (await screen.findByText(name)).closest('summary')
    expect(summary).toHaveTextContent('#71')
    expect(summary).toHaveTextContent('Manual')
    expect(summary?.querySelector('time')?.textContent).toBeTruthy()
  }
})

it('lists direct steps and wake triggers once per bot and links to its operations', async () => {
  const wake = {
    ...newFlow('other'),
    source: 'wake' as const,
    wakeBot: 'mate',
    wakeCaller: 'team',
    id: 'first',
    name: 'Entrada do cliente',
  }
  vi.spyOn(api, 'eventFlows').mockResolvedValue({
    ...data,
    bots: { ...data.bots, other: 'Nina' },
    flows: [
      wake,
      { ...newFlow('mate'), name: 'Faturas', id: 'second' },
      { ...wake, steps: newFlow('mate').steps, name: 'Revisão', id: 'third' },
      { ...newFlow('other'), name: 'Interno', id: 'unrelated' },
    ],
  })
  renderLists()
  const triggered = await screen.findAllByRole('link', { name: /Entrada do cliente/ })
  expect(triggered).toHaveLength(2)
  expect(triggered[0]).toHaveTextContent('Crew API wake')
  expect(triggered[0]).toHaveAttribute('href', '/event-flows?flow=first')
  expect(screen.getAllByText('Faturas')).toHaveLength(2)
  expect(screen.getAllByText('Revisão')).toHaveLength(2)
  expect(screen.queryByText('Interno')).toBeNull()
  expect(screen.getAllByRole('link', { name: 'Operations' })[0]).toHaveAttribute('href', '/event-flows?operations=mate')
})

it('shares one cached workflow list across bot panels', async () => {
  const list = vi.spyOn(api, 'eventFlows').mockResolvedValue(data)
  const client = renderLists()
  await waitFor(() =>
    expect(
      client
        .getQueryCache()
        .getAll()
        .some((q) => q.state.data === data),
    ).toBe(true),
  )
  expect(list).toHaveBeenCalledTimes(1)
})
it('offers agent help on a failed list request', async () => {
  vi.spyOn(api, 'eventFlows').mockRejectedValue(new Error('offline'))
  renderLists()
  expect((await screen.findAllByTestId('notice'))[0].dataset.agent).toBe('true')
})
it('keeps a failed save in the editor without agent navigation', async () => {
  render(
    <Editor
      initial={newSketch('Local')}
      bots={{}}
      onBack={vi.fn()}
      onSave={vi.fn().mockRejectedValue(new Error('offline'))}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect((await screen.findByTestId('notice')).dataset.agent).toBe('false')
})
it('retains changes during save with the new revision', async () => {
  let complete: (v: EventFlowResponse) => void = () => {}
  const save = vi.fn(
    () =>
      new Promise<EventFlowResponse>((resolve) => {
        complete = resolve
      }),
  )
  const draft = newSketch('Original')
  render(<Editor initial={draft} bots={{}} onBack={vi.fn()} onSave={save} />)
  const button = screen.getByRole('button', { name: 'Save' })
  fireEvent.click(button)
  fireEvent.change(screen.getByDisplayValue('Original'), { target: { value: 'Edited' } })
  await act(async () => complete({ ...data, flow: { ...draft, id: 'id', revision: 'v1' } }))
  expect(screen.getByDisplayValue('Edited')).toBeTruthy()
  fireEvent.click(button)
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'id', revision: 'v1', name: 'Edited' }), false)
})
it('copies a mount-aware webhook URL', () => {
  const { container } = render(
    <Editor
      initial={{ ...newFlow('mate'), id: 'id', revision: 'v1' }}
      bots={{ mate: 'Mate' }}
      onBack={vi.fn()}
      onSave={vi.fn()}
    />,
  )
  fireEvent.click(container.querySelector('.react-flow__node[data-id="0"] button')!)
  expect(screen.getByDisplayValue(location.origin + '/proxy/kirocrew/api/flow-events?id=id')).toBeTruthy()
})

it('shares provider metadata queries across editors', async () => {
  const { FlowGithub } = await import('./FlowGithub')
  const { ActionFields, TriggerFields } = await import('./FlowForm')
  const flow = { ...newFlow('mate'), triggerAccount: 'account' }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ ...data, triggers: [], schema: {} })
  render(
    <QueryClientProvider client={client}>
      {[1, 2].map((n) => (
        <div key={n}>
          <FlowGithub flow={flow} update={vi.fn()} />
          <TriggerFields flow={flow} dirty update={vi.fn()} />
          <ActionFields
            step={{ kind: 'composio', account: 'account', app: 'test', tool: 'read', bot: 'mate' }}
            change={vi.fn()}
          />
        </div>
      ))}
    </QueryClientProvider>,
  )
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
})
it('shows a failed webhook relay configuration in the editor', async () => {
  const { FlowGithub } = await import('./FlowGithub')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.spyOn(api, 'eventFlows').mockRejectedValue(new Error('offline'))
  render(
    <QueryClientProvider client={client}>
      <FlowGithub flow={{ ...newFlow('mate'), source: 'webhook' }} update={vi.fn()} />
    </QueryClientProvider>,
  )
  expect((await screen.findByTestId('notice')).dataset.agent).toBe('false')
})

it('clears the repository search when the GitHub installation changes', async () => {
  const { FlowGithub } = await import('./FlowGithub')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const flow = { ...newFlow('mate'), installation: '71' }
  const update = vi.fn()
  vi.spyOn(api, 'eventFlows').mockImplementation(async (body) => ({
    ...data,
    repositories: body.installation === '71' ? ['crew/red', 'crew/blue'] : ['other/green'],
  }))
  const panel = (installation: string) => (
    <QueryClientProvider client={client}>
      <FlowGithub flow={{ ...flow, installation }} update={update} />
    </QueryClientProvider>
  )
  const { rerender } = render(panel('71'))
  fireEvent.click(screen.getByRole('button', { name: 'List repositories' }))
  const search = await screen.findByRole('searchbox')
  fireEvent.change(search, { target: { value: 'blue' } })
  expect(screen.queryByRole('checkbox', { name: 'crew/red' })).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'crew/blue' }))
  expect(update).toHaveBeenCalledWith({ repos: ['crew/blue'] })
  fireEvent.change(screen.getByRole('textbox', { name: 'Installation ID' }), { target: { value: '95' } })
  expect(update).toHaveBeenCalledWith({ installation: '95', repos: [], active: false })
  rerender(panel('95'))
  fireEvent.click(screen.getByRole('button', { name: 'List repositories' }))
  expect(await screen.findByRole('searchbox')).toHaveValue('')
  expect(screen.getByRole('searchbox')).toHaveAccessibleName('Search repositories')
  expect(screen.getByRole('checkbox', { name: 'other/green' })).not.toBeChecked()
  expect(screen.queryByRole('checkbox', { name: 'crew/blue' })).toBeNull()
})
