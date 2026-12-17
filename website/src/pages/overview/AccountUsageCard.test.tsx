import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { AccountReport, accountView } from './AccountUsageCard'

const data = {
  labels: { 'kiro/b': 'Extra' },
  active: 'kiro/b',
  daily: [
    { day: '2026-12-16', account: 'kiro/primary', credits: 2, tokens: 0, cost: 0 },
    { day: '2026-12-16', account: 'kiro/b', credits: 3, tokens: 0, cost: 0 },
    { day: '2026-12-17', account: 'kiro/b', credits: 4, tokens: 0, cost: 0 },
    { day: '2026-12-17', account: 'codex/unknown', credits: 0, tokens: 42, cost: 1 },
  ],
  switches: [{ ts: 1, from: 'kiro/primary', to: 'kiro/b', reason: 'usage_limit' }],
}

it('separates units, historical accounts and switches in both directions', () => {
  expect(accountView(data, '', '').total).toEqual({ credits: 9, tokens: 42, cost: 1 })
  expect(accountView(data, 'kiro', '').total.tokens).toBe(0)
  const view = accountView(data, 'kiro', 'kiro/b')
  expect(view.total.credits).toBe(7)
  expect(view.days.map(row => row.credits)).toEqual([4, 3])
  expect(view.switches).toHaveLength(1)
  expect(accountView(data, 'kiro', 'kiro/primary').switches).toHaveLength(1)
  expect(accountView(data, 'codex', '').switches).toHaveLength(0)
})

it('marks only the selected account and shows the reason for switching', () => {
  render(<AccountReport data={data} />)
  expect(screen.getByText('Active in this chat').parentElement?.textContent).toContain('Extra')
  expect(screen.getByText(/Usage limit reached/)).toBeTruthy()
  expect(screen.getAllByText(/Unidentified account/).length).toBeGreaterThan(0)
})
