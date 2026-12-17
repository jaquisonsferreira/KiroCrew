import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { RunSteps, StepFields, validStep } from './FlowSteps'
import type { FlowStep } from '../api/client/config'

afterEach(() => vi.restoreAllMocks())

const decision: FlowStep = { kind: 'decision', path: 'event.title', prompt: 'Choose', choices: ['Finance', 'Support'], threshold: 80 }

it('shows labeled choices, a minimum probability and an explicit data field', () => {
  const change = vi.fn()
  render(<StepFields step={decision} childrenFlows={[]} extra={[]} botOptions={{ options: [] }} accounts={[]} change={change} />)
  expect(screen.getByDisplayValue('Support')).toBeTruthy()
  expect(screen.getByDisplayValue('event.title')).toBeTruthy()
  fireEvent.change(screen.getByDisplayValue('80'), { target: { value: '92' } })
  expect(change).toHaveBeenCalledWith({ ...decision, threshold: 92 })
  expect(validStep(decision, {}, [])).toBe(true)
  expect(validStep({ ...decision, choices: ['A', 'a'] }, {}, [])).toBe(false)
})

it('routes an uncertain decision without a generic approval button', async () => {
  const request = vi.spyOn(api, 'eventFlows').mockResolvedValue({ bots: {}, flows: [], runs: [], enabled: true, errors: {} })
  const nodes = { 2: { status: 'approval', reason: 'decision', choices: decision.choices } }
  const run = { id: 3, flow: 'flow', revision: 'rev', created: 1, status: 'approval', step: 1, result: '', ref: 'demo', nodes }
  render(<RunSteps run={run} refresh={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Support' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith({ op: 'resolveDecision', run: 3, node: 2, choice: 'choice_1' }))
})

it('allows event paths with Unicode keys accepted by the runtime', () => {
  expect(validStep({ ...decision, path: 'event.índice' }, {}, [])).toBe(true)
  expect(validStep({ ...decision, path: 'event.two words' }, {}, [])).toBe(false)
})

it.each([['owner', 'Chosen by the owner'], ['model', 'Chosen by the model']])('attributes a %s decision without showing an obsolete pending warning', (origin, label) => {
  const nodes = { 2: { status: 'completed', origin, selected: 'Support', branch: 'choice_1',
    ...(origin === 'owner' && { reason: 'missing_input', suggestion: 'Finance', score: 53 }) } }
  const run = { id: 4, flow: 'flow', revision: 'rev', created: 1, status: 'completed', step: 1, result: '', ref: 'sample', nodes }
  render(<RunSteps run={run} refresh={vi.fn()} />)
  expect(screen.getByText(label + ' · Support')).toBeTruthy()
  expect(screen.queryByText('Input field missing or empty')).toBeNull()
  expect(screen.queryByText(/Finance/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Support' })).toBeNull()
})
