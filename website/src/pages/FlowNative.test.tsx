import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { RunSteps, validStep } from './FlowSteps'
import { NativeFields } from './FlowNative'

afterEach(() => vi.restoreAllMocks())

const base = { bots: {}, flows: [], runs: [], enabled: true, errors: {} }
const step = { kind: 'kas' as const, slot: 'main', project: '/work', source: 'bundled://review', arguments: '{}' }

it('pairs the selected recipe with the open chat and project', async () => {
  const client = new QueryClient()
  vi.spyOn(api, 'eventFlows').mockResolvedValue({ ...base, status: 'ok', chats: [{ slot: 'main', title: 'Notes', project: '/work' }], recipes: [{ name: 'Review', source: step.source, inputs: ['subject'] }] })
  render(<QueryClientProvider client={client}><NativeFields step={step} patch={vi.fn()} /></QueryClientProvider>)
  expect(await screen.findByText('Review')).toBeTruthy()
  expect(screen.getByText(/subject/)).toBeTruthy()
  expect(validStep(step, {}, [])).toBe(true)
  expect(validStep({ ...step, arguments: '{"count":3}' }, {}, [])).toBe(false)
})

it('warns when the chat has moved and never suggests inputs from its new project', async () => {
  const client = new QueryClient()
  vi.spyOn(api, 'eventFlows').mockResolvedValue({
    ...base, status: 'ok', chats: [{ slot: 'main', title: 'Notes', project: '/other' }],
    recipes: [{ name: 'Review', source: step.source, inputs: ['other_parameter'] }],
  })
  const patch = vi.fn()
  render(<QueryClientProvider client={client}><NativeFields step={step} patch={patch} /></QueryClientProvider>)
  expect(await screen.findByText(/Open the original project chat/)).toBeTruthy()
  expect(screen.queryByText(/other_parameter/)).toBeNull()
  expect(patch).not.toHaveBeenCalled()
})

it('requires a specific launch and surfaces changes without granting approval', async () => {
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ ...base, status: 'kas_chat' })
  const nodes = { 2: { status: 'approval', reason: 'kas_launch', slot: 'main' } }
  const run = { id: 6, flow: 'demo', revision: '1', created: 1, status: 'approval', step: 1, result: '', ref: 'example', nodes }
  render(<RunSteps run={run} refresh={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Start in chat' }))
  expect(request).not.toHaveBeenCalled()
  const buttons = await screen.findAllByRole('button', { name: 'Start in chat' })
  fireEvent.click(buttons[buttons.length - 1])
  await waitFor(() => expect(request).toHaveBeenCalledWith({ op: 'startNative', run: 6, node: 2 }))
  expect(await screen.findByText(/Open the original project chat/)).toBeTruthy()
})
