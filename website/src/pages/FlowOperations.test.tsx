import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { renderWithProviders } from '../test/helpers'
import { BotFlows } from './members/BotFlows'
import { FlowOperations } from './FlowOperations'
import type { EventFlowResponse } from '../api/client/config'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('filters active bots and opens the associated flow without conflating missing cost and zero', async () => {
  const bot = { busy: false, queued: 0, next: null, flows: [], activity: [], attempts: 0, tokens: 0, credits: 0 }
  const activity = [{
    run: 37, node: 3, flow: 'f', started: 1701000000, finished: 1701000012,
    status: 'degraded', metrics: { firstVisibleMs: 0 },
  }]
  const data: EventFlowResponse = {
    enabled: true, bots: { m: 'Álpha', b: 'Beta' }, errors: {}, runs: [],
    flows: [{ id: 'f', revision: 'r', name: 'Invoices', event: '', humans: true, ready: true, active: true, branch: '', path: '', equals: '', labels: [], repos: [], steps: [], source: 'manual' }],
    operations: { attention: [], bots: { m: { ...bot, busy: true, attempts: 1, flows: ['f'], activity }, b: bot } },
  }
  vi.spyOn(api, 'eventFlows').mockResolvedValue(data)
  const edit = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><FlowOperations data={data} edit={edit} refresh={vi.fn()} /></QueryClientProvider>)
  expect(await screen.findByText('Beta')).toBeTruthy()
  expect(screen.getByText('No bot turns in this period')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'alpha' } })
  expect(screen.queryByText('Beta')).toBeNull()
  fireEvent.click(screen.getByText('Álpha'))
  expect(screen.getByText('#37 · Step 2 · Partial answer')).toBeInTheDocument()
  expect(screen.getByText(/First visible text · 0/)).toBeInTheDocument()
  fireEvent.click(screen.getByText('Invoices'))
  expect(edit).toHaveBeenCalledWith(data.flows[0])
  expect(screen.getAllByText(/Cost unavailable/).length).toBeGreaterThan(0)
})

it('reuses a fresh workflow list when the confirmed bot panel replaces its opening panel', async () => {
  const list = vi.spyOn(api, 'eventFlows').mockResolvedValue({
    enabled: true, bots: { ops: 'oncall' }, errors: {}, runs: [], flows: [],
  })
  vi.useFakeTimers()
  vi.setSystemTime(1701000000000)
  const sockets: { onopen: () => void }[] = []
  vi.stubGlobal('WebSocket', class {
    close = vi.fn()
    onopen = vi.fn()
    constructor() {
      sockets.push(this)
    }
  })
  const panel = renderWithProviders(<BotFlows key="opening" name="oncall" />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
    sockets[0].onopen()
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByRole('link', { name: 'Operations' })).toHaveAttribute('href', '/event-flows?operations=ops')
  panel.rerender(<BotFlows key="confirmed" name="oncall" />)
  await act(async () => {
    sockets[1].onopen()
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByRole('link', { name: 'Operations' })).toHaveAttribute('href', '/event-flows?operations=ops')
  expect(list).toHaveBeenCalledExactlyOnceWith({ op: 'list' })
})
