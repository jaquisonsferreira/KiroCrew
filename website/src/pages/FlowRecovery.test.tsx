import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { RunSteps } from './FlowSteps'

afterEach(() => vi.restoreAllMocks())

const run = { id: 5, flow: 'demo', revision: '1', created: 1, status: 'approval', step: 1, result: '', ref: 'demo' }

it('accepts a partial answer separately from authorizing another bot turn', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ bots: {}, flows: [], runs: [], enabled: true, errors: {} })
  const nodes = { 2: { status: 'approval', reason: 'degraded', session: 'one', uncertain: true } }
  render(<QueryClientProvider client={client}><RunSteps run={{ ...run, nodes }} refresh={vi.fn()} /></QueryClientProvider>)
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Use partial answer' }))
  expect(request).not.toHaveBeenCalled()
  expect(await screen.findByText('Continue the workflow with the partial answer?')).toBeTruthy()
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Step 1')
  const buttons = await screen.findAllByRole('button', { name: 'Use partial answer' })
  fireEvent.click(buttons[buttons.length - 1])
  await waitFor(() => expect(request).toHaveBeenCalledWith({ op: 'acceptPartial', run: 5, node: 2 }))
})

it('shows the pending answer before previous attempts only when opened', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const sessions = [
    { session: 'one', started: 1, status: 'completed', prompt: 'Earlier question', answer: 'Earlier answer', truncated: false },
    { session: 'two', started: 2, status: 'degraded', prompt: 'Current question', answer: 'Current answer', truncated: true },
  ]
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ bots: {}, flows: [], runs: [], enabled: true, errors: {}, sessions })
  const nodes = { 2: { status: 'approval', reason: 'degraded', session: 'two', uncertain: true } }
  const { container } = render(<QueryClientProvider client={client}><RunSteps run={{ ...run, nodes }} refresh={vi.fn()} /></QueryClientProvider>)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Review partial answer'))
  await screen.findByText('Current answer')
  expect(request).toHaveBeenCalledExactlyOnceWith({ op: 'sessions', run: 5, node: 2 })
  expect(Array.from(container.querySelectorAll('pre'), (block) => block.textContent)).toEqual([
    'Current answer', 'Current question', 'Earlier question', 'Earlier answer',
  ])
})

it('distinguishes a potentially completed operation from a routine retry', () => {
  const nodes = { 2: { status: 'running', reason: 'interrupted', uncertain: true } }
  render(<RunSteps run={{ ...run, nodes, status: 'interrupted' }} refresh={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'Repeat after checking' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy()
})

it('asks for verification when a bot stream ended without a confirmed result', () => {
  const nodes = { 2: { status: 'failed', reason: 'incomplete', uncertain: true } }
  render(<RunSteps run={{ ...run, nodes, status: 'failed' }} refresh={vi.fn()} />)
  expect(screen.getByText('The bot did not confirm completion.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Repeat after checking' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Use partial answer' })).toBeNull()
})
