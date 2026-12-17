import { expect, it, vi } from 'vitest'
import { screen, render, fireEvent, act, within } from '@testing-library/react'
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
it('shows the permission warning in the dialog body and keeps the action visible', async () => {
  const saved = { ...newFlow('mate'), id: 'saved', revision: '1' }
  render(<Editor initial={saved} bots={{ mate: 'Mate' }} onBack={vi.fn()} onSave={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Test' }))
  fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveAccessibleName('Run now')
  expect(within(dialog).getByText(/Manual runs ignore filters/)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
})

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

it('changes a bot into a decision and offers both branches', () => {
  render(
    <Editor
      initial={newFlow('mate')}
      bots={{ mate: 'Mate' }}
      onBack={() => undefined}
      onSave={async () => undefined}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Add bot' }))
  fireEvent.click(screen.getByRole('button', { name: 'Step type' }))
  expect(screen.getByLabelText('Variable path')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add bot' }))
  expect(screen.getByRole('button', { name: 'Run when' })).toBeTruthy()
})

it('opens the board menu and toggles the interface without stealing text shortcuts', async () => {
  const { container } = render(
    <Editor
      initial={newFlow('mate')}
      bots={{ mate: 'Mate' }}
      onBack={() => undefined}
      onSave={async () => undefined}
    />,
  )
  fireEvent.contextMenu(container.querySelector('.react-flow__pane')!, { clientX: 120, clientY: 95 })
  fireEvent.click(await screen.findByText('Hide interface'))
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  fireEvent.keyDown(document, { ctrlKey: true, key: '/' })
  expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Workflow name' }), { ctrlKey: true, key: 'f' })
  expect(screen.queryByRole('searchbox')).toBeNull()
  fireEvent.keyDown(document, { metaKey: true, key: 'f' })
  expect(screen.getByRole('searchbox')).toBeTruthy()
})

it('keeps the board search open inside the panel and dismisses it when the user returns to the canvas', () => {
  const { container } = render(
    <Editor initial={newFlow('mate')} bots={{ mate: 'Mate' }} onBack={() => undefined} onSave={async () => undefined} />,
  )
  fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
  const search = screen.getByRole('searchbox')
  fireEvent.pointerDown(search)
  expect(search).toBeInTheDocument()
  fireEvent.pointerDown(container.querySelector('.react-flow__pane')!)
  expect(screen.queryByRole('searchbox')).toBeNull()
})

it('selects all workflow nodes and clears selection on escape', () => {
  const { container } = render(
    <Editor
      initial={newFlow('mate')}
      bots={{ mate: 'Mate' }}
      onBack={() => undefined}
      onSave={async () => undefined}
    />,
  )
  fireEvent.keyDown(document, { metaKey: true, key: 'a' })
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(3)
  fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
  expect(screen.getByRole('searchbox')).toBeInTheDocument()
  expect(fireEvent.keyDown(document, { key: 'Escape', isComposing: true })).toBe(true)
  expect(screen.getByRole('searchbox')).toBeInTheDocument()
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(3)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(0)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
})

it('finds sketch comments and focuses the corresponding item', async () => {
  const { newSketch, createItem } = await import('./sketch')
  const draft = newSketch('Discovery')
  const note = createItem('note', 'lemon', [{ x: 0, y: 0 }], 'Review')
  note.comments = ['Aprovação comercial']
  draft.canvas.items = [note]
  const { container } = render(
    <Editor initial={draft} bots={{ mate: 'Mate' }} onBack={() => undefined} onSave={async () => undefined} />,
  )
  fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'comercial' } })
  expect(screen.getByText(/Review · Aprovação comercial/)).toBeTruthy()
  fireEvent.change(search, { target: { value: 'aprovacao' } })
  expect(screen.getByText(/Review · Aprovação comercial/)).toBeTruthy()
  fireEvent.compositionStart(search)
  fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
  expect(search).toBeInTheDocument()
  expect(screen.getByRole('search', { name: 'Search' })).toContainElement(search)
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(0)
  fireEvent(search, Object.assign(new Event('compositionend', { bubbles: true }), { data: '한' }))
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(1)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(0)
})

it('targets the clicked step even if the trigger inspector is open', async () => {
  const { container } = render(
    <Editor
      initial={newFlow('mate')}
      bots={{ mate: 'Mate' }}
      onBack={() => undefined}
      onSave={async () => undefined}
    />,
  )
  const right = (id: string) =>
    fireEvent.contextMenu(container.querySelector('.react-flow__node[data-id="' + id + '"] button')!, {
      clientX: 40,
      clientY: 30,
    })
  right('2')
  expect(await screen.findByText('Bring to front')).toBeTruthy()
  expect(screen.queryByText('Run from this trigger')).toBeNull()
  fireEvent.click(screen.getByText('Duplicate'))
  expect(container.querySelectorAll('.react-flow__node')).toHaveLength(4)
  right('0')
  expect(await screen.findByText('Run from this trigger')).toBeTruthy()
  expect(screen.queryByText('Add node')).toBeNull()
  fireEvent.click(screen.getByText('Lock'))
  expect(getComputedStyle(container.querySelector('.react-flow__node[data-id="0"]')!).pointerEvents).not.toBe('none')
  right('0')
  expect(await screen.findByText('Unlock')).toBeTruthy()
})

it('shows the roster identity in bot pickers and cards while saving the original id', async () => {
  const save = vi.fn()
  const draft = {
    ...newFlow('mate'),
    source: 'manual' as const,
    name: 'Check',
    steps: [{ bot: 'mate', prompt: 'Review' }],
  }
  const { container } = render(
    <Editor
      initial={draft}
      bots={{ mate: 'mate' }}
      roster={[{ name: 'mate', display_name: 'atlas', avatar: {} }]}
      onBack={() => undefined}
      onSave={save}
    />,
  )
  fireEvent.click(container.querySelector('.react-flow__node[data-id="2"] button')!)
  expect(screen.getAllByText('atlas')).toHaveLength(2)
  expect(screen.queryByText('mate')).toBeNull()
  expect(container.querySelector('.react-flow__node[data-id="2"] img')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Ask a bot' }))
  expect(screen.getAllByText('atlas')).toHaveLength(2)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ steps: [{ bot: 'mate', prompt: 'Review' }] }), false)
})

it('leaves composing keys alone and deletes a selected sketch item through the board shortcut', async () => {
  const { newSketch, createItem } = await import('./sketch')
  const draft = newSketch('Review')
  draft.canvas.items = [createItem('note', 'lemon', [{ x: 0, y: 0 }], 'Sample')]
  const { container } = render(
    <Editor initial={draft} bots={{ mate: 'Mate' }} onBack={() => undefined} onSave={async () => undefined} />,
  )
  fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(1)
  expect(fireEvent.keyDown(document, { key: 'Backspace', keyCode: 229 })).toBe(true)
  expect(container.querySelectorAll('.react-flow__node.selected')).toHaveLength(1)
  expect(fireEvent.keyDown(document, { key: 'Delete' })).toBe(false)
  expect(container.querySelectorAll('.react-flow__node')).toHaveLength(0)
})

it('opens saved messages only on demand for the selected run and step', async () => {
  const { api } = await import('../api/client')
  const { RunSteps } = await import('./FlowSteps')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const client = new QueryClient()
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({
    bots: {},
    errors: {},
    flows: [],
    runs: [],
    enabled: true,
    accounts: [],
    sessions: [
      {
        session: 'local',
        started: 100,
        status: 'completed',
        answer: 'Local reply',
        prompt: 'Local question',
        truncated: false,
      },
    ],
  })
  try {
    render(
      <QueryClientProvider client={client}>
        <RunSteps
          run={{
            id: 17,
            flow: 'flow',
            revision: 'rev',
            created: 1,
            status: 'completed',
            ref: '',
            step: 2,
            result: '',
            nodes: { '2': { status: 'completed', session: 'local' } },
          }}
          refresh={async () => undefined}
        />
      </QueryClientProvider>,
    )
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Session history'))
    expect(await screen.findByText('Local reply')).toBeTruthy()
    expect(screen.getByText('Local question')).toBeTruthy()
    expect(client.getQueryCache().getAll()).toHaveLength(1)
    expect(request).toHaveBeenCalledWith({ op: 'sessions', run: 17, node: 2 })
  } finally {
    request.mockRestore()
  }
})
