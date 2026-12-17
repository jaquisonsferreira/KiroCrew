import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { Editor, newFlow } from './EventFlows'

afterEach(() => vi.restoreAllMocks())

const base = { bots: {}, flows: [], runs: [], enabled: true, errors: {}, status: 'queued',
  simulation: { turns: 1, seconds: 0, approvals: 0, unresolved: 1 },
  trace: [{ node: 2, status: 'pending' as const, detail: 'Read the title' }] }

function openTest() {
  const client = new QueryClient()
  const draft = { ...newFlow('mate'), source: 'manual' as const, event: '', name: 'Demo', steps: [{ bot: 'mate', prompt: 'Read the title' }] }
  render(<QueryClientProvider client={client}><Editor initial={draft} bots={{ mate: 'Scout' }} onSave={vi.fn()} onBack={vi.fn()} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Test' }))
}

it('simulates a draft and allows a sample reply without enqueueing anything', async () => {
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue(base)
  openTest()
  fireEvent.click(screen.getByRole('button', { name: 'Simulate flow' }))
  expect(await screen.findByText('Simulation results')).toBeTruthy()
  const reply = await screen.findByLabelText('Example output · 1')
  fireEvent.change(reply, { target: { value: '{"ok":true}' } })
  fireEvent.click(screen.getByRole('button', { name: 'Simulate flow' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'preview', examples: { 2: { answer: '{"ok":true}' } } })))
  expect(request.mock.calls.every(([body]) => body.op === 'preview')).toBe(true)
})

it('invalidates a previous trace after changing the sample', async () => {
  vi.spyOn(api, 'eventFlows').mockResolvedValue(base)
  openTest()
  fireEvent.click(screen.getByRole('button', { name: 'Simulate flow' }))
  expect(await screen.findByText('Simulation results')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Sample event'), { target: { value: '{' } })
  expect(screen.queryByText('Simulation results')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Simulate flow' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
})
