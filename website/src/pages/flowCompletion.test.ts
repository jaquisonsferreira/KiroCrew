import { expect, it } from 'vitest'
import { complete, fieldOptions, matching, tokenAt } from './flowCompletion'

const data = { 'índice': true, 'not.a.path': false, 'two words': false, 'box-2': { items: [1, null] } }

it('matches the event parser and does not invent paths for unsupported keys', () => {
  const options = fieldOptions(JSON.stringify(data))
  expect(options?.map((o) => o.path)).toEqual(['event.índice', 'event.box-2', 'event.box-2.items', 'event.box-2.items.0', 'event.box-2.items.1'])
  expect(fieldOptions('[]')).toBeNull()
  expect(fieldOptions('bad input')).toBeNull()
  expect(fieldOptions('{}')).toEqual([])
})

it('replaces the whole current path, never a JSON key or a previous expression', () => {
  const source = '{"key":"{{event.a}} and {{event.c|ustomer.unknown}}"}'
  const value = source.replace('|', '')
  const cursor = source.indexOf('|')
  const token = tokenAt(value, cursor, 'json')
  expect(token).toMatchObject({ query: 'event.c' })
  if (!token) throw new Error('Expected a field token')
  expect(complete(value, 'event.customer.name', token, 'json').value).toBe('{"key":"{{event.a}} and {{event.customer.name}}"}')
  expect(tokenAt('{"event.":1}', 8, 'json')).toBeNull()
  expect(tokenAt('read myevent.', 13, 'text')).toBeNull()
  expect(tokenAt('{{previous.', 11, 'json')).toBeNull()
})

it('keeps direct paths bare and inserts templates in prompts', () => {
  expect(complete('event.c', 'event.cash', { start: 0, end: 7 }, 'path').value).toBe('event.cash')
  expect(complete('Check ', 'event.cash', { start: 6, end: 6 }, 'text').value).toBe('Check {{event.cash}}')
  expect(complete('', 'event.cash', { start: 0, end: 0 }, 'json').value).toBe('{"cash":"{{event.cash}}"}')
})

it('limits work on deeply nested events without recursive stack overflow', () => {
  const event = '{"x":'.repeat(8000) + '1' + '}'.repeat(8000)
  const fields = fieldOptions(event) ?? []
  expect(fields.length).toBeGreaterThan(0)
  expect(fields.every((option) => option.path.length <= 180)).toBe(true)
})

it.each([
  ['{"nested":{"value":{{event.x|}}', '{"nested":{"value":"{{event.id}}"}}'],
  ['{"nested":{"value":{{event.x|}}}}', '{"nested":{"value":"{{event.id}}"}}'],
  ['{"value":"{{event.x|}"}', '{"value":"{{event.id}}"}'],
  ['{"value":{{event.x|}}}', '{"value":"{{event.id}}"}'],
  ['{"value":"{{event.x|}}"}', '{"value":"{{event.id}}"}'],
])('distinguishes placeholder braces from object braces in %s', (source, expected) => {
  const text = source.replace('|', '')
  const token = tokenAt(text, source.indexOf('|'), 'json')
  if (!token) throw new Error('Expected an event expression')
  expect(complete(text, 'event.id', token, 'json').value).toBe(expected)
})

it('adds a property instead of modifying an object key when using the picker', () => {
  const source = '{"title":1}'
  expect(JSON.parse(complete(source, 'event.id', { start: 3, end: 3 }, 'json').value))
    .toEqual({ title: 1, id: '{{event.id}}' })
})

it('searches by ordered names, an optional list index and accents without changing the stored path', () => {
  const fields = fieldOptions(JSON.stringify({
    order: { items: Array.from({ length: 13 }, () => ({ unitPrice: 25 })) },
    endereço: { destino: { município: 'Curitiba' } },
    units: { items: 1 },
  })) ?? []
  const paths = (query: string) => matching(fields, query, true).map(({ path }) => path)
  expect(paths('items unit')).toHaveLength(13)
  expect(paths('event.order.items.unitPrice')).toHaveLength(13)
  expect(paths('order.items[1].price')).toEqual(['event.order.items.1.unitPrice'])
  expect(paths('  ENDERECO   municipio ')).toEqual(['event.endereço.destino.município'])
  expect(paths('unitPrice items')).toEqual([])
  expect(paths('items[99].price')).toEqual([])
  expect(matching(fields, 'event.items.unitPrice', false)).toEqual([])
})

it('puts top-level fields ahead of long arrays and still allows finding a specific item', () => {
  const fields = fieldOptions(JSON.stringify({ items: Array.from({ length: 100 }, () => ({ name: 'Item' })), id: 2 })) ?? []
  expect(matching(fields, 'event.', false).slice(0, 2).map((x) => x.path)).toEqual(['event.items', 'event.id'])
  expect(matching(fields, 'items.91.na', true).map((x) => x.path)).toEqual(['event.items.91.name'])
})

it('completes after the closing brace as a field of the object', () => {
  const text = '{"fixed":42} {{event.c'
  const token = tokenAt(text, text.length, 'json')
  if (!token) throw new Error('Expected the trailing token')
  expect(JSON.parse(complete(text, 'event.customer', token, 'json').value)).toEqual({
    fixed: 42, customer: '{{event.customer}}',
  })
})

it('replaces a selected primitive without invalidating the JSON', () => {
  const text = '{"label":42,"fixed":true}'
  expect(JSON.parse(complete(text, 'event.score', { start: 9, end: 11 }, 'json').value))
    .toEqual({ label: '{{event.score}}', fixed: true })
})

it.each([
  ['{"customer":{event.id|}}', { customer: { id: '{{event.id}}' } }],
  ['{"customer":{"id":1, {{event.id|}}', { customer: { id: 1, id_2: '{{event.id}}' } }],
  ['{"ids":[event.id|]}', { ids: ['{{event.id}}'] }],
  ['{"ids":[0, {{event.id|]}', { ids: [0, '{{event.id}}'] }],
  ['{"customer":{"id":1, event.id| "keep":2}}', { customer: { id: 1, id_2: '{{event.id}}', keep: 2 } }],
] as const)('adds a field in the object or list at the cursor in %s', (draft, expected) => {
  const text = draft.replace('|', '')
  const token = tokenAt(text, draft.indexOf('|'), 'json')
  if (!token) throw new Error('Expected a field')
  expect(JSON.parse(complete(text, 'event.id', token, 'json').value)).toEqual(expected)
})

it('preserves braces in keys and quoted values around a new property', () => {
  const source = '{"{":{"data":"}","object":{}}}'
  const start = source.indexOf('{}') + 1
  const result = complete(source, 'event.id', { start, end: start }, 'json')
  expect(JSON.parse(result.value)).toEqual({ '{': { data: '}', object: { id: '{{event.id}}' } } })
})

it.each([
  ['{"values":[|1,2]}', ['{{event.id}}', 1, 2]],
  ['{"values":[1,|2]}', [1, '{{event.id}}', 2]],
  ['{"values":[1|,2]}', [1, '{{event.id}}', 2]],
  ['{"values":[1,2|]}', [1, 2, '{{event.id}}']],
  ['{"values":[{"x":1}|]}', [{ x: 1 }, '{{event.id}}']],
  ['{"values":[[1, |2]]}', [[1, '{{event.id}}', 2]]],
  ['{"values":[|{"x":"}"}]}', ['{{event.id}}', { x: '}' }]],
  ['{"values":[1, event.i| 2]}', [1, '{{event.id}}', 2]],
] as const)('inserts at the cursor among existing array values in %s', (draft, expected) => {
  const text = draft.replace('|', '')
  const start = draft.indexOf('|')
  const result = complete(text, 'event.id', tokenAt(text, start, 'json') ?? { start, end: start }, 'json')
  expect(JSON.parse(result.value)).toEqual({ values: expected })
  expect(result.value.slice(0, result.caret)).toMatch(/"\{\{event\.id\}\}"$/)
})

it('appends successive picks to the same array without changing its siblings', () => {
  const text = '{"items":[],"keep":true}'
  const start = text.indexOf(']')
  const first = complete(text, 'event.id', { start, end: start }, 'json')
  const next = complete(first.value, 'event.name', { start: first.caret, end: first.caret }, 'json')
  expect(JSON.parse(next.value)).toEqual({ items: ['{{event.id}}', '{{event.name}}'], keep: true })
})

it.each([
  [String.raw`{"text":"one\|ntwo"}`, 'one\n{{event.id}}two'],
  [String.raw`{"text":"a\|"b"}`, 'a"{{event.id}}b'],
  [String.raw`{"text":"a\|\b"}`, 'a\\{{event.id}}b'],
  [String.raw`{"text":"one\u00|41two"}`, 'oneA{{event.id}}two'],
])('leaves JSON escapes intact when the picker is opened in %s', (draft, expected) => {
  const source = draft.replace('|', '')
  const start = draft.indexOf('|')
  const result = complete(source, 'event.id', { start, end: start }, 'json')
  expect(JSON.parse(result.value)).toEqual({ text: expected })
  expect(result.value.slice(0, result.caret)).toMatch(/\{\{event\.id\}\}$/)
})

it.each([
  '{"|name|":"Ana","keep":true}',
  '{|"name"|:"Ana","keep":true}',
  '{"name":|"Ana","keep":true|}',
  '{"name":"A|na","keep":|true}',
  '{"name":"Ana"|,"keep"|:true}',
  '{"name":"Ana","keep":t|ru|e}',
])('preserves surrounding keys when the selected range crosses JSON boundaries in %s', (draft) => {
  const value = draft.replaceAll('|', '')
  const start = draft.indexOf('|')
  const end = draft.lastIndexOf('|') - 1
  const result = complete(value, 'event.id', { start, end }, 'json')
  expect(JSON.parse(result.value)).toEqual({ name: 'Ana', keep: true, id: '{{event.id}}' })
})

it('keeps the object valid if only one of the quotes in a list is selected', () => {
  const source = '{"items":["a","b"]}'
  const start = source.indexOf('"b"')
  const result = complete(source, 'event.id', { start, end: start + 1 }, 'json')
  expect(JSON.parse(result.value)).toEqual({ items: ['a', 'b'], id: '{{event.id}}' })
})

it('can replace an explicitly selected whole template', () => {
  const text = '{"old":"value"}'
  const result = complete(text, 'event.order.id', { start: 0, end: text.length }, 'json')
  expect(JSON.parse(result.value)).toEqual({ id: '{{event.order.id}}' })
})

it.each([
  ['{"ref":"{{event.cart[1].rows[0].i|d}}"}', 'event.cart.1.rows.0.i'],
  ['{"ref":"{{event.cart[1].rows[|0].id}}"}', 'event.cart.1.rows.'],
  ['{"ref":"{{event.cart[1].rows[0|].id}}"}', 'event.cart.1.rows.0'],
  ['{"ref":{{event.c|art[1].rows[0].id}}}', 'event.c'],
])('replaces the complete indexed token at %s', (source, query) => {
  const text = source.replace('|', '')
  const token = tokenAt(text, source.indexOf('|'), 'json')
  expect(token?.query).toEqual(query)
  if (!token) throw new Error('Expected an indexed field token')
  expect(complete(text, 'event.cart.1.rows.0.id', token, 'json').value).toBe('{"ref":"{{event.cart.1.rows.0.id}}"}')
})

it('puts the exact field first when the event also has longer or differently cased names', () => {
  const fields = fieldOptions(JSON.stringify({ order: { identifier: 98, ID: 12, id: 57 }, idNumber: 314, id: 82 })) ?? []
  expect(matching(fields, 'event.order.id', false)[0]?.path).toBe('event.order.id')
  expect(matching(fields, 'event.order.ID', false)[0]?.path).toBe('event.order.ID')
  expect(matching(fields, 'order.id', true)[0]?.path).toBe('event.order.id')
  expect(matching(fields, 'id', true)[0]?.path).toBe('event.id')
})

it('offers the exact list element first in the picker when a bracketed index is provided', () => {
  const fields = fieldOptions(JSON.stringify({ cart: { items: Array.from({ length: 14 }, (_, id) => ({ idNumber: 2, id })) } })) ?? []
  expect(matching(fields, 'cart.items[1].id', true).map(({ path }) => path))
    .toEqual(['event.cart.items.1.id', 'event.cart.items.1.idNumber'])
})

it('keeps a qualified path within its parent while typing even if it also exists in an archive', () => {
  const fields = fieldOptions(JSON.stringify({
    order: { items: [{}, { id: 17 }] },
    archive: { order: { items: [{}, { id: 3, address: 4 }] } },
    preorder: { items: [{}, { id: 6 }] },
  })) ?? []
  const matches = (query: string) => matching(fields, query, false).map(({ path }) => path)
  expect(matches('event.order.items.1.')).toEqual(['event.order.items.1.id'])
  expect(matches('event.order.items.1.a')).toEqual([])
  expect(matches('event.address')).toEqual(['event.archive.order.items.1.address'])
  expect(matching(fields, 'items[1].address', true).map(({ path }) => path)).toEqual(['event.archive.order.items.1.address'])
})
