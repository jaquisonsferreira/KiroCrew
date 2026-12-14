import { it, expect, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { FlowForm } from './FlowForm'

it('edits a nested numeric argument without converting its type', () => {
  const change = vi.fn()
  render(
    <FlowForm
      schema={{ properties: { issue: { type: 'object', properties: { number: { type: 'integer' } } } } }}
      values={{}}
      change={change}
    />,
  )
  fireEvent.change(screen.getByLabelText('number'), { target: { value: '14' } })
  expect(change).toHaveBeenCalledWith({ issue: { number: 14 } })
})

it('binds an integer argument to an event variable without editing JSON', () => {
  const change = vi.fn()
  render(<FlowForm variables schema={{ properties: { number: { type: 'integer' } } }} values={{}} change={change} />)
  fireEvent.click(screen.getByRole('button', { name: 'Variable' }))
  expect(change).toHaveBeenCalledWith({ number: '{{previous}}' })
})
