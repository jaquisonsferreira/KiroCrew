import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DesktopFields } from './FlowDesktop'

it('keeps human review by default and exposes the exact criterion', () => {
  const patch = vi.fn()
  render(<DesktopFields step={{ kind: 'desktop', bot: 'id', mode: 'browser', prompt: 'Look', check: 'Results?', review: 'owner' }} patch={patch} />)
  expect(screen.getByDisplayValue('Results?')).toBeTruthy()
  const toggle = screen.getByRole('switch')
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  expect(patch).toHaveBeenCalledWith({ review: 'smart' })
})
