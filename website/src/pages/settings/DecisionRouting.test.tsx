import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import * as layout from '../../hooks/useContainerWidth'
import { namedCeiling } from '../../test/namedCeiling'
import { renderSection, stubGateway, stubHostedProvider } from '../../test/decisionsCardTestUtils'
import { DecisionRouting } from './DecisionRouting'

afterEach(() => vi.restoreAllMocks())

it('never sends a benchmark or changes a destination on mount', async () => {
  vi.spyOn(api, 'decisionDestinations').mockResolvedValue({ hosted: 'https://example.org', allowed: ['flow.route'] })
  const save = vi.spyOn(api, 'saveDecisionRoutes').mockResolvedValue({ points: ['flow.route'] })
  const run = vi.spyOn(api, 'benchmarkDecisionModel')
  render(<QueryClientProvider client={new QueryClient()}><DecisionRouting endpoint="http://127.0.0.1:8102/v1/systemone" local active="Plumb" allowed points={[]} /></QueryClientProvider>)
  expect(save).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  const control = screen.getByRole('switch', { name: /Smart decision/ })
  await waitFor(() => expect(control.hasAttribute('aria-disabled')).toBe(false))
  fireEvent.click(control)
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Review destinations' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Save destinations' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith("http://127.0.0.1:8102/v1/systemone", "https://example.org", ["flow.route"]))
})

it('shows the authorized targets without changing the provider response', async () => {
  const list = vi.spyOn(api, 'decisionDestinations').mockResolvedValue({ hosted: 'https://example.org', allowed: ['flow.route'] })
  render(<QueryClientProvider client={new QueryClient()}><DecisionRouting endpoint="http://localhost" local active="Plumb" allowed points={[]} /></QueryClientProvider>)
  await waitFor(() => expect(list).toHaveBeenCalledWith('http://localhost'))
  await waitFor(() => expect(screen.getByRole('switch', { name: /Smart decision/ }).hasAttribute('aria-disabled')).toBe(false))
  expect(screen.getAllByRole('switch').filter((item) => !item.hasAttribute('aria-disabled'))).toHaveLength(1)
})

it('renders the hosted target in the full settings card without running the benchmark', async () => {
  stubGateway({ enabled: true })
  stubHostedProvider()
  const run = vi.spyOn(api, 'benchmarkDecisionModel')
  renderSection()
  await waitFor(() => screen.getByLabelText('Jev API key'), namedCeiling('HOSTED_KEY_DRAWS', 5000))
  expect(screen.getByRole('button', { name: 'Run test · Jev, hosted by TypeSafe' })).toBeTruthy()
  expect(run).not.toHaveBeenCalled()
})

it.each([
  [412, 'horizontal'],
  [686, 'vertical'],
] as const)('orients the decision list within a %i px pane', async (width, orientation) => {
  vi.spyOn(layout, 'useContainerWidth').mockReturnValue([() => undefined, width])
  stubGateway({ enabled: true })
  renderSection()
  const flow = await screen.findByRole('tab', { name: /Smart decision/ })
  expect(flow.closest('[role="tablist"]')?.getAttribute('aria-orientation')).toBe(orientation)
  flow.focus()
  fireEvent.keyDown(flow, { key: 'Home' })
  const first = screen.getByRole('tab', { name: /Automatic skill choice/ })
  expect(first.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(first)
  const second = screen.getByRole('tab', { name: /Risky tool-call notes/ })
  const reveal = vi.fn()
  Object.defineProperty(second, 'scrollIntoView', { configurable: true, value: reveal })
  fireEvent.keyDown(first, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(second)
  if (orientation === 'horizontal') expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  fireEvent.keyDown(second, { key: 'End' })
  expect(document.activeElement).toBe(flow)
})
