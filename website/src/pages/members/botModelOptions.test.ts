import { expect, it } from 'vitest'
import { botModelOptions } from './botModelOptions'

it('labels a bare pin from its advertised pairs and preserves effort on switch', () => {
  const options = botModelOptions([
    { model_name: 'first[low]', display_name: 'First (low)' },
    { model_name: 'second[medium]' }, { model_name: 'second[low]' },
    { model_name: 'third[high]' },
  ], 'codex')
  expect(options.label('first')).toBe('First')
  expect(options.choices('first[low]', '').ids).toEqual(['first[low]', 'second[low]', 'third[high]'])
})

it('keeps context windows and non-Codex ids intact', () => {
  const rows = [{ model_name: 'example[1m]' }, { model_name: 'example[high]' }]
  expect(botModelOptions(rows, 'claude').choices('auto', '').ids).toEqual(rows.map(row => row.model_name))
  expect(botModelOptions(rows, 'codex').choices('example[1m]', '').levels).toBeUndefined()
})
