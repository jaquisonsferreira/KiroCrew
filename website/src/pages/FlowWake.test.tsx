import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { WakeFields } from './FlowWake'
import { RunSteps } from './FlowSteps'

afterEach(() => vi.restoreAllMocks())

it('displays an authorized source and the owner review boundary', async () => {
  const client = new QueryClient()
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ bots: {}, flows: [], runs: [], enabled: true, errors: {}, callers: [{ id: 'company', name: 'Inbox' }] })
  render(<QueryClientProvider client={client}><WakeFields bot="id" caller="company" bots={{ id: 'Scout' }} update={vi.fn()} /></QueryClientProvider>)
  expect(await screen.findByText(/Inbox/)).toBeTruthy()
  expect(screen.getByText(/Review each reference/)).toBeTruthy()
  expect(request).toHaveBeenCalledWith({ op: 'wakeCallers', bot: 'id' })
})

it('labels the external reference as the trigger', () => {
  const nodes = { 1: { status: 'approval', reason: 'wake_review', detail: 'Inbox · item' } }
  const run = { id: 4, created: 0, flow: 'one', status: 'approval', ref: 'item', step: 0, revision: 'rev', result: '', nodes }
  render(<RunSteps run={run} refresh={vi.fn()} />)
  expect(screen.queryByText(/Step 0/)).toBeNull()
  expect(screen.getByText(/Inbox · item/)).toBeTruthy()
})
