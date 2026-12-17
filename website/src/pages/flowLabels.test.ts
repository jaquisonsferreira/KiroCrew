import { expect, it } from 'vitest'
import { i18nT } from '../i18n/t'
import { flowLabelKey, reasonLabelKey, simulationLabelKey } from './flowLabels'

it.each([
  ['branch', 'Different target branch'],
  ['duplicate', 'Duplicate event'],
  ['degraded', 'Partial answer'],
  ['retry', 'Retry scheduled'],
  ['wake', 'Crew API wake'],
  ['issue.labeled', 'Label added'],
  ['pr.reviewRequested', 'Review requested'],
  ['ci.failed', 'Workflow run failed'],
  ['approval', 'Awaiting approval'],
  ['new.status', 'Unknown status'],
  ['constructor', 'Unknown status'],
])('uses a readable workflow label for %s', (value, label) => {
  expect(i18nT(flowLabelKey(value))).toBe(label)
})

it('distinguishes a simulation from a live result and bounds new reason codes', () => {
  expect(i18nT(simulationLabelKey('mocked'))).toBe('Example used')
  expect(i18nT(simulationLabelKey('changed'))).toBe('Unknown status')
  expect(i18nT(reasonLabelKey('kas_wait'))).toBe('Follow the run and approvals in the chat.')
  expect(i18nT(reasonLabelKey('kas_future'))).toBe('Unknown status')
})
