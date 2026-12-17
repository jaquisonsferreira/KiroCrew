import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { captureMockDefaults } from './mockDefaults'
import { ProviderLimits, remaining } from '../shell/nav/ProviderLimits'

vi.mock('../api/client', () => ({ api: { openCodeBalance: vi.fn(async () => ({ name: "Lab", provider: "deepseek", remaining: 3.5, currency: "USD" })), accountLimits: vi.fn() } }))
vi.mock('../hooks/sharedCrew/useSharedCrew', () => ({ useViewerIsNotOwner: () => ({ owner: true }) }))
vi.mock('../store', () => ({ useAppSelector: () => 'chat' }))

const now = Date.parse('2026-12-13T18:00:00Z')
const hour = { usedPercent: 8, minutes: 300, resetsAt: now / 1000 + 7200 }
const week = { usedPercent: 59, minutes: 10080, resetsAt: now / 1000 + 86400 }

const restoreApi = captureMockDefaults(api)
beforeEach(restoreApi)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('selects the tightest unexpired window and never reports a negative balance', () => {
  expect(remaining([week, hour], now)).toBe(41)
  expect(remaining([week, hour], now + 86400000)).toBeNull()
  expect(remaining([{ ...hour, usedPercent: 125 }], now)).toBe(0)
  expect(remaining([{ ...hour, usedPercent: 0, resetsAt: null }], now)).toBe(100)
  expect(remaining([], now)).toBeNull()
})

it('shows the selected profile, separates the reserves and handles a weekly-only plan', async () => {
  vi.mocked(api.accountLimits).mockImplementation(async backend => ({ accounts: backend === 'claude' ? [
    { primary: true, label: null, selected: false, windows: [hour] },
    { primary: false, label: 'Studio', selected: true, windows: [week, hour] },
  ] : [{ primary: true, label: null, selected: true, windows: [week] }] }))
  const open = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}>
    <ProviderLimits collapsed={false} kiro={{ used: 50, limit: 100, bonusCredits: [], overage: 0, stale: false }} onKiro={open} />
  </QueryClientProvider>)
  const claude = await screen.findByRole('button', { name: /Claude.*41%/ })
  expect((await screen.findByText(/\$3.50/)).closest('[title]')).toHaveClass('text-[13px]')
  const codex = await screen.findByRole('button', { name: /Codex.*41%/ })
  fireEvent.click(claude)
  const detail = within(await screen.findByRole('dialog'))
  expect(detail.getByText('Studio')).toBeVisible()
  expect(detail.getByText('Primary account')).toBeVisible()
  expect(detail.getAllByText(/92% left/)).toHaveLength(2)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(codex)
  const single = within(await screen.findByRole('dialog'))
  expect(single.getByText('7-day')).toBeVisible()
  expect(single.queryByText('5-hour')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Kiro.*50%/ }))
  expect(open).toHaveBeenCalledOnce()
})
