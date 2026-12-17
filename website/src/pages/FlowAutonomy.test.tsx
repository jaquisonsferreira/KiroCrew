import { fireEvent, render, screen } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import { AutonomyField } from './FlowAutonomy'

it('requires an explicit grant tied to the displayed offer', () => {
  const offer = { mode: 'read' as const, fingerprint: 'a'.repeat(64) }
  const change = vi.fn()
  const view = render(<AutonomyField offer={offer} onChange={change} />)
  fireEvent.click(screen.getByRole('switch'))
  expect(change).toHaveBeenCalledWith(offer)
  view.rerender(<AutonomyField value={offer} onChange={change} />)
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Require approval' }))
  expect(change).toHaveBeenCalledWith(undefined)
})
