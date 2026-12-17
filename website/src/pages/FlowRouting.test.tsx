import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { BudgetFields, RouteFields, TurnMetrics, validRouting } from './FlowRouting'

it('shows budget amounts in dollars while storing whole cents', () => {
  const onChange = vi.fn()
  const budget = { dailyCents: 200, monthlyCents: 1000, reserveCents: 25 }
  render(<BudgetFields value={budget} onChange={onChange} />)
  fireEvent.change(screen.getByDisplayValue('0.25'), { target: { value: '0.37' } })
  expect(onChange).toHaveBeenCalledWith({ ...budget, reserveCents: 37 })
  expect(validRouting({ budget })).toBe(true)
  expect(validRouting({ budget: { ...budget, dailyCents: 5 } })).toBe(false)
})

it('shows the selected bot override and can return to the flow setting', () => {
  const onChange = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><RouteFields value={{ profile: 'economy' }} bot="Alpha" onChange={onChange} /></QueryClientProvider>)
  expect(screen.getByText(/Alpha/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Use flow settings' }))
  expect(onChange).toHaveBeenCalledWith(undefined)
})

it('labels catalog estimates separately from reported charges', () => {
  render(<TurnMetrics value={{ account: 'Primary', model: 'demo', costSource: 'catalog', costUsd: 0.003, input: 5, output: 8 }} />)
  expect(screen.getByText(/Estimated/)).toBeTruthy()
  expect(screen.getByText(/Primary/)).toBeTruthy()
})
