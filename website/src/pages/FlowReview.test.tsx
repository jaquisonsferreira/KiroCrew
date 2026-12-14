import { it, expect, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { api } from '../api/client'
import { BotFlows } from './members/BotFlows'
import { Editor, newFlow } from './EventFlows'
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
vi.mock('./useFlowUpdates', () => ({ useFlowUpdates: () => undefined }))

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
