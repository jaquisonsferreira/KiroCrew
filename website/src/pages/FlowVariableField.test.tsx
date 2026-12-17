import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FlowEventSource, FlowVariableField } from './FlowVariableField'
import { fieldOptions, type InputMode } from './flowCompletion'

const event = { customer: { name: 'Helena', number: 12, active: true }, items: [{ product: 'Livro', units: 3 }], contact: { 'display-name': 'Davi' } }

function editor(initial = '{}', sample = JSON.stringify(event), mode: InputMode = 'json') {
  const edit = vi.fn()
  function Form() {
    const [value, change] = useState(initial)
    return <FlowEventSource fields={fieldOptions(sample)} edit={edit}>
      <FlowVariableField label="Value" mode={mode} value={value} change={change} rows={5} maxLength={16000} picker />
    </FlowEventSource>
  }
  render(<Form />)
  return { field: screen.getByLabelText<HTMLTextAreaElement>('Value'), edit }
}

function enter(field: HTMLTextAreaElement, text: string) {
  const caret = text.indexOf('|')
  field.focus()
  fireEvent.change(field, { target: { value: text.replace('|', ''), selectionStart: caret, selectionEnd: caret } })
}

it('dismisses suggestions from the close button and restores focus to the field', () => {
  const { field } = editor()
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  const close = screen.getByRole('button', { name: 'Close suggestions' })
  close.focus()
  expect(fireEvent.keyDown(close, { key: 'Escape' })).toBe(false)
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(field).toHaveFocus()
})

it('returns bare paths for path inputs and preserves whole placeholders in text', () => {
  const { field } = editor('', JSON.stringify(event), 'path')
  enter(field, 'event.customer.na|')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(field.value).toBe('event.customer.name')
})

it('uses a selected text range when the picker is opened from a prompt', () => {
  const { field } = editor('Customer: sample!', JSON.stringify(event), 'text')
  field.setSelectionRange(10, 16)
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  fireEvent.click(screen.getByRole('option', { name: /event.customer.name/ }))
  expect(field.value).toBe('Customer: {{event.customer.name}}!')
})

it('does not display credential values at any nesting level', () => {
  const { field } = editor('{}', JSON.stringify({ authorization: { value: 'sensitive' }, apiKey: 'sensitive', normal: 'Bearer sensitive' }))
  enter(field, '{"x":event.|}')
  expect(screen.getByRole('listbox').textContent).not.toContain('sensitive')
})

it('does not silently truncate or alter a template on overflow', () => {
  const { field } = editor()
  const draft = '{"x":"' + 'a'.repeat(15980) + ' {{event.c|"}'
  enter(field, draft)
  fireEvent.click(screen.getByRole('option', { name: /event.customer.name/ }))
  expect(screen.getByRole('alert').textContent).toBeTruthy()
  expect(field.value).toBe(draft.replace('|', ''))
})

it('closes the suggestions when the pointer or focus leaves the whole field', () => {
  const { field } = editor()
  const outside = render(<button type="button">Outside</button>).getByText('Outside')
  enter(field, '{"x":event.c|}')
  expect(screen.getByRole('listbox')).toBeTruthy()
  fireEvent.pointerDown(outside)
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  expect(document.activeElement).toBe(screen.getByRole('searchbox'))
  fireEvent.focusIn(outside)
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('adds consecutive fields without mixing them into the last string', () => {
  const { field } = editor()
  const insert = screen.getByRole('button', { name: 'Insert field' })
  for (const name of [/event.customer.name/, /event.customer.active/]) {
    fireEvent.click(insert)
    fireEvent.click(screen.getByRole('option', { name }))
  }
  expect(JSON.parse(field.value)).toEqual({ name: '{{event.customer.name}}', active: '{{event.customer.active}}' })
})

it('can browse every suggestion even without knowing the field name', () => {
  const { field } = editor('{}', JSON.stringify({ items: Array.from({ length: 55 }, (_, id) => id) }))
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  expect(screen.queryByRole('option', { name: /event.items.54/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next fields' }))
  expect(screen.getByRole('option', { name: /event.items.30/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Previous fields' }))
  const search = screen.getByRole('searchbox')
  fireEvent.keyDown(search, { key: 'ArrowUp' })
  const last = screen.getByRole('option', { name: /event.items.54/ })
  expect(search.getAttribute('aria-activedescendant')).toBe(last.id)
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ '54': '{{event.items.54}}' })
})

it('brings the menu into view as a whole when the viewport is short', () => {
  const { field } = editor()
  const observed: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function () { observed.push(this) }
  onTestFinished(() => { Element.prototype.scrollIntoView = original })
  enter(field, '{"value":event.|}')
  const list = screen.getByRole('listbox')
  expect(observed.some((element) => element.contains(list))).toBe(true)
})

function commitText(field: HTMLElement, data: string) {
  fireEvent(field, Object.assign(new Event('compositionend', { bubbles: true }), { data }))
}

it.each(['Enter', 'Tab', 'Escape', 'ArrowDown'])('leaves %s to the input method through the commit key', (key) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const { field } = editor()
  enter(field, '{"id":event.customer.|}')
  const selected = field.getAttribute('aria-activedescendant')
  fireEvent.compositionStart(field)
  commitText(field, '名')
  expect(fireEvent.keyDown(field, { key })).toBe(false)
  expect(field.value).toBe('{"id":event.customer.}')
  expect(field.getAttribute('aria-activedescendant')).toBe(selected)
  vi.runOnlyPendingTimers()
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(field.value).toBe('{"id":"{{event.customer.name}}"}')
})

it('locates nested items by name and inserts only the canonical path at the selection', () => {
  const { field } = editor('{"count":0,"other":true}')
  field.setSelectionRange(9, 10)
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'items units' } })
  const match = screen.getByRole('option', { name: /event.items.0.units/ })
  expect(match).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ count: '{{event.items.0.units}}', other: true })
  expect(field).toHaveFocus()
})

it('keeps the field search open on composition and accepts the next intentional Enter', () => {
  const { field } = editor()
  fireEvent.click(screen.getByRole('button', { name: 'Insert field' }))
  const search = screen.getByRole('searchbox')
  fireEvent.compositionStart(search)
  fireEvent.change(search, { target: { value: 'units' } })
  fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
  expect(field.value).toBe('{}')
  commitText(search, '한')
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(JSON.parse(field.value)).toEqual({ units: '{{event.items.0.units}}' })
})

it('opens the picker for a selection that starts inside a placeholder', () => {
  const { field } = editor('Note: {{event.customer.name}}', JSON.stringify(event), 'text')
  field.setSelectionRange(14, 27)
  fireEvent.keyDown(field, { key: ' ', ctrlKey: true })
  expect(screen.getByRole('searchbox')).toHaveFocus()
  fireEvent.click(screen.getByRole('option', { name: /event.items.0.units/ }))
  expect(field.value).toBe('Note: {{event.items.0.units}}')
})

it('preserves the multiline editor newline shortcut', () => {
  const { field } = editor()
  enter(field, '{"id":event.customer.|}')
  expect(fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })).toBe(true)
  expect(field.value).toBe('{"id":event.customer.}')
})

it.each([
  ['json', '{"qty":"{{event.items[0].un|}}"}', '{"qty":"{{event.items.0.units}}"}'],
  ['json', '{"qty":event.items[0].un|}', '{"qty":"{{event.items.0.units}}"}'],
  ['json', '{"qty":[event.items[0].un|]}', '{"qty":["{{event.items.0.units}}"]}'],
  ['path', 'event.items[0].un|', 'event.items.0.units'],
  ['text', 'Qty {{event.items[0].un|its}}!', 'Qty {{event.items.0.units}}!'],
] as const)('completes a typed array index in %s for %s', (mode, source, expected) => {
  const { field } = editor('', JSON.stringify(event), mode)
  enter(field, source)
  expect(screen.getByRole('option', { name: /event.items.0.units/ })).toHaveTextContent('3')
  fireEvent.keyDown(field, { key: 'Tab' })
  expect(field.value).toBe(expected)
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('limits a complete list index to the selected item and its own fields', () => {
  const sample = { items: Array.from({ length: 13 }, (_, id) => ({ id })), archive: { items: [{}, { count: 7 }] } }
  const { field } = editor('{}', JSON.stringify(sample))
  enter(field, '{"value":event.items[1|}')
  expect(screen.getByRole('option', { name: /event\.items\.10 Object/ })).toBeInTheDocument()
  enter(field, '{"value":event.items[1]|}')
  expect(screen.getAllByRole('option')).toHaveLength(2)
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(field.value).toBe('{"value":"{{event.items.1.id}}"}')
})
