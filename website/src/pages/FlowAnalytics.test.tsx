import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { EventFlowResponse } from '../api/client/config'
import { fmtElapsed } from '../i18n/format'
import { FlowAnalytics } from './FlowAnalytics'
import { usd } from './FlowRouting'

afterEach(() => vi.restoreAllMocks())

const metrics = { attempts: 2, completed: 1, running: 0, interrupted: 0, degraded: 1, failed: 0,
  reported: 0, estimated: 1, reportedUsd: 0, estimatedUsd: .142, unknown: 1, tokens: 200, cached: 12, credits: 0,
  medianFirstMs: 200, p95FirstMs: 300, durationMs: 1000, visible: 1, quota: 0 }
const runs = { completed: 1, active: 0, failed: 1, rejected: 0 }
const data: EventFlowResponse = {
  enabled: true, bots: { m: 'Alpha' }, errors: {}, runs: [],
  flows: [{ id: 'f', name: 'Reviews', event: '', humans: true, ready: true, active: true, branch: '', path: '', equals: '', labels: [], repos: [], steps: [], source: 'manual' }],
  analytics: {
    since: 0, until: 86400, totals: metrics, runs,
    series: [{ start: 0, end: 86400, metrics }],
    budgets: [{ flow: 'f', dayUsd: .91, monthUsd: 2, dailyUsd: 1, monthlyUsd: 10, reserveUsd: .1 }],
    bots: [{ id: 'm', metrics }], flows: [{ id: 'f', metrics, runs }],
    accounts: [{ id: 'route', account: 'Example', backend: 'cloud', model: 'Small', metrics }],
  },
}

function open(value: EventFlowResponse) {
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue(value)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><FlowAnalytics data={data} edit={vi.fn()} /></QueryClientProvider>)
  return request
}

it('separates estimated cost, unavailable cost, budget reservations and account activity', async () => {
  const request = open(data)
  expect(await screen.findByText('Alpha')).toBeTruthy()
  expect(screen.getAllByText(usd(.142)).length).toBeGreaterThan(0)
  expect(screen.getAllByText('Unpriced calls').length).toBeGreaterThan(0)
  expect(screen.getByText('Insufficient budget for another attempt')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Accounts and models' }))
  expect(screen.getByText(/Example.*Small/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '30 days' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith({ op: 'analytics', days: 30, flowId: '' }))
})

it('marks an empty window without claiming a zero price or latency', async () => {
  if (!data.analytics) throw new Error('Missing analytics')
  const empty = { ...data.analytics, totals: { ...metrics, attempts: 0, reported: 0, estimated: 0, unknown: 0, estimatedUsd: 0, medianFirstMs: null, p95FirstMs: null },
    series: [], budgets: [], accounts: [], bots: [], flows: [], runs: { completed: 0, failed: 0, active: 0, rejected: 0 } }
  open({ ...data, analytics: empty })
  expect(await screen.findByText('No runs in this period')).toBeTruthy()
  expect(screen.queryByText(usd(0))).toBeNull()
})

it('opens the flow breakdown when runs have no bot calls', async () => {
  if (!data.analytics) throw new Error('Missing analytics')
  const empty = { ...metrics, attempts: 0, completed: 0, degraded: 0, estimated: 0, unknown: 0, estimatedUsd: 0 }
  open({ ...data, analytics: { ...data.analytics, totals: empty, budgets: [], accounts: [], bots: [], flows: [{ id: 'f', metrics: empty, runs }] } })
  const label = await screen.findByText('Reviews')
  const summary = label.closest('summary')
  expect(summary?.textContent).toContain('Completed · 1')
  expect(summary?.textContent).not.toContain('Completed · 0')
  expect(screen.getByRole('button', { name: 'Workflows' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Bots' }))
  expect(screen.getByText('No bot turns in this period')).toBeTruthy()
  expect(screen.queryByText(usd(0))).toBeNull()
})

it('keeps the most recent interval in the tab order and lets the keyboard explore all 30 days', async () => {
  if (!data.analytics) throw new Error('Missing analytics')
  const series = Array.from({ length: 30 }, (_, i) => ({ start: i * 86400, end: (i + 1) * 86400, metrics }))
  open({ ...data, analytics: { ...data.analytics, until: 30 * 86400, series } })
  const chart = await screen.findByRole('toolbar', { name: 'Bot activity' })
  const bars = within(chart).getAllByRole('button')
  expect(bars).toHaveLength(30)
  expect(bars.filter(bar => bar.tabIndex === 0)).toEqual([bars[29]])
  bars[29].focus()
  fireEvent.keyDown(bars[29], { key: 'ArrowLeft' })
  expect(bars[28]).toHaveFocus()
  fireEvent.keyDown(bars[28], { key: 'Home' })
  expect(bars[0]).toHaveFocus()
  fireEvent.keyDown(bars[0], { key: 'ArrowRight' })
  expect(bars[1]).toHaveFocus()
  expect(within(chart).queryByRole('button', { pressed: true })).toBeNull()
  fireEvent.click(bars[1])
  expect(within(chart).getByRole('button', { pressed: true })).toBe(bars[1])
  fireEvent.keyDown(bars[1], { key: 'End' })
  expect(bars[29]).toHaveFocus()
  expect(within(chart).getByRole('button', { pressed: true })).toBe(bars[1])
  fireEvent.click(bars[1])
  expect(within(chart).queryByRole('button', { pressed: true })).toBeNull()
})

it('distinguishes accepted partial answers from complete calls and uses readable latency units', async () => {
  if (!data.analytics) throw new Error('Missing analytics')
  const partial = { ...metrics, attempts: 1, completed: 0, estimated: 0, estimatedUsd: 0, medianFirstMs: 65280, p95FirstMs: 65280 }
  open({ ...data, analytics: {
    ...data.analytics, totals: partial, bots: [{ id: 'm', metrics: partial }],
    accounts: [{ id: 'route', account: '', backend: '', model: '', metrics: partial }],
  } })
  const bot = (await screen.findByText('Alpha')).closest('summary')
  expect(bot?.textContent).toContain('Partial answer · 1')
  expect(bot?.textContent).not.toContain('Completed · 0')
  expect(bot?.textContent).toContain('Unpriced calls · 1')
  expect(screen.getAllByText((_, node) => node?.tagName === 'DD' && node.textContent === fmtElapsed(65280)).length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: 'Accounts and models' }))
  expect(screen.getByText('Account and model not reported')).toBeInTheDocument()
})

it('renders the chart and breakdown in the same window without sharing a React key', async () => {
  const errors = vi.spyOn(console, 'error')
  open(data)
  await screen.findByText('Alpha')
  expect(errors.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(false)
})

it('labels the selected chart total and keeps known free calls separate from missing prices', async () => {
  if (!data.analytics) throw new Error('Missing analytics')
  const free = { ...metrics, attempts: 1, reported: 1, estimatedUsd: 0, estimated: 0, unknown: 0, degraded: 0 }
  open({ ...data, analytics: { ...data.analytics, totals: free, series: [{ start: 0, end: 86400, metrics: free }] } })
  const chart = await screen.findByRole('toolbar', { name: 'Bot activity' })
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('Bot turns · 1')
  expect(screen.getAllByText(usd(0)).length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: 'Tokens' }))
  expect(status).toHaveTextContent('Tokens · 200')
  fireEvent.click(within(chart).getByRole('button'))
  expect(status).toHaveTextContent('Tokens · 200')
})
