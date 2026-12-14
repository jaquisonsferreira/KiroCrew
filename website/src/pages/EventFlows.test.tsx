import { expect, it, vi } from 'vitest'
import { screen, render, fireEvent, act } from '@testing-library/react'
import { Editor, newFlow } from './EventFlows'

vi.mock('../components/SimpleSelect', () => ({
  default: ({
    onChange,
    optionLabels,
    value,
    options,
  }: {
    onChange: (s: string) => void
    optionLabels: string[]
    value: string
    options: string[]
  }) => <button onClick={() => onChange(options[1])}>{optionLabels[options.indexOf(value)]}</button>,
}))
it('builds a merge trigger and a second step without enabling the webhook', () => {
  const draft = newFlow('mate')
  render(<Editor initial={draft} bots={{ mate: 'Mate' }} onBack={() => undefined} onSave={async () => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Event' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add bot' }))
  expect(screen.getAllByText('Mate').length).toBeGreaterThan(1)
  expect(screen.getByRole('button', { name: 'GitHub webhook Pull request merged' })).toBeTruthy()
  expect(draft.active).toBe(false)
})

it('shows the board, lets the user close the inspector and add a branch from the filters', () => {
  render(
    <Editor
      initial={newFlow('mate')}
      bots={{ mate: 'Mate' }}
      onBack={() => undefined}
      onSave={async () => undefined}
    />,
  )
  expect(screen.getByRole('button', { name: 'Fit workflow' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))
  expect(screen.queryByRole('button', { name: 'Event' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add branch after Conditions' }))
  expect(screen.getByRole('button', { name: 'Input from' })).toBeTruthy()
})

it('saves an empty sketch without a bot and hides execution controls', async () => {
  const { newSketch } = await import('./sketch')
  const save = vi.fn()
  render(<Editor initial={newSketch('Discovery')} bots={{}} onBack={() => undefined} onSave={save} />)
  expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Sticky note' })).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ source: 'sketch', active: false, steps: [] }), false)
})

it('only enables image export for a populated board', async () => {
  const { newSketch } = await import('./sketch')
  const { createItem } = await import('./sketch')
  const draft = newSketch('Sketch')
  const props = { bots: {}, onBack: () => undefined, onSave: async () => undefined }
  const root = render(<Editor initial={draft} {...props} />)
  expect(screen.getByRole('button', { name: 'Export PNG' }).hasAttribute('disabled')).toBe(true)
  root.unmount()
  render(
    <Editor
      initial={{ ...draft, canvas: { ...draft.canvas, items: [createItem('note', 'lemon', [{ x: 0, y: 0 }])] } }}
      {...props}
    />,
  )
  expect(screen.getByRole('button', { name: 'Export PNG' }).hasAttribute('disabled')).toBe(false)
})
