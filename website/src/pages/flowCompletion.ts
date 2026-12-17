import { includesFolded } from '../utils/fuzzyMatch'

export type InputMode = 'text' | 'path' | 'json'
export type Range = { start: number; end: number }
export type EventField = {
  path: string
  type: 'object' | 'array' | 'number' | 'boolean' | 'string' | 'null'
  preview?: string | number | boolean
}

const segment = /^[\p{L}\p{N}_-]+$/u
const sensitive = /(?:password|passphrase|passwd|senha|segredo|secret|token|authorization|api[_-]?key|access[_-]?key|credential|signature|cookie|private[_-]?key)/i

function field(path: string, value: unknown): EventField {
  if (Array.isArray(value)) return { path, type: 'array', preview: value.length }
  if (value === null) return { path, type: 'null' }
  if (typeof value === 'object') return { path, type: 'object', preview: Object.keys(value).length }
  const type = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string'
  if (sensitive.test(path)) return { path, type, preview: '•••' }
  if (typeof value === 'number' || typeof value === 'boolean') return { path, type, preview: value }
  const text = String(value)
  if (text.length > 60 || /^\s*Bearer\s+/i.test(text)) return { path, type }
  return { path, type, preview: text }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function parseObject(raw: string): Record<string, unknown> | null {
  const value = parseJson(raw)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function fieldOptions(sample: string): EventField[] | null {
  const root = parseObject(sample)
  if (!root) return null
  const fields: EventField[] = []
  const visit = (value: object, prefix: string) => {
    const children: [string, unknown][] = Object.entries(value)
    for (const [key, item] of children) {
      const path = prefix + '.' + key
      if (path.length > 180 || !segment.test(key)) continue
      fields.push(field(path, item))
      if (item && typeof item === 'object') visit(item, path)
    }
  }
  visit(root, 'event')
  return fields
}

const commonPaths = [
  'event.title', 'event.comment.body', 'event.issue.title', 'event.pull_request.title',
  'event.workflow_run.conclusion', 'event.pull_request.number', 'event.issue.number',
  'event.action', 'event.id', 'event.ref', 'event.scheduled_at', 'event.type',
]

export function quickPaths(fields: EventField[] | null) {
  const available = new Set(fields?.map(({ path }) => path))
  return commonPaths.filter((path) => available.has(path)).slice(0, 2)
}

function matchesSegments(path: string, terms: string[]) {
  let index = 0
  for (const part of path.split('.')) {
    const term = terms[index]
    const matches = /^\d+$/.test(term)
      ? part === term
      : part.includes(term) || (/\P{ASCII}/u.test(part + term) && includesFolded(part, term))
    if (!matches) continue
    index += 1
    if (index === terms.length) return true
  }
  return false
}

export function matching(fields: EventField[], query: string, search: boolean, closedIndex = false) {
  const input = search ? query.trim() : query
  const needle = input.toLowerCase()
  const target = indexedQuery(search && !needle.startsWith('event.') ? 'event.' + input : input)
  const suffix = needle.replace(/^event\./, '')
  const terms = search ? suffix.replace(/\[(\d+)\]/g, '.$1.').split(/[.\s]+/).filter(Boolean) : []
  const includeNested = search || (suffix !== needle && !suffix.includes('.'))
  const exact: EventField[] = []
  const direct: EventField[] = []
  const deeper: EventField[] = []
  const nested: EventField[] = []
  const related: EventField[] = []
  for (const item of fields) {
    const path = item.path.toLowerCase()
    if (item.path === target) exact.push(item)
    else if (closedIndex) {
      if (path === needle) direct.push(item)
      else if (path.startsWith(needle + '.')) deeper.push(item)
    } else if (path.startsWith(needle)) {
      if (path.indexOf('.', Math.max(6, needle.length)) === -1) direct.push(item)
      else deeper.push(item)
    } else if (includeNested && path.slice(6).includes(suffix)) nested.push(item)
    else if (terms.length && matchesSegments(path.slice(6), terms)) related.push(item)
  }
  return [...exact, ...direct, ...deeper, ...nested, ...related]
}

function quoteStart(text: string, caret: number) {
  let start = -1
  for (let i = 0; i < caret; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '"') start = start < 0 ? i : -1
  }
  return start
}

function inProperty(text: string, start: number) {
  const quote = quoteStart(text, start)
  return quote >= 0 && /^"(?:[^"\\]|\\.)*"\s*:/u.test(text.slice(quote))
}

function indexedQuery(path: string) {
  return path.replace(/\[(\d+)\]/g, '.$1').replace(/\[(\d*)$/, '.$1')
}

function remainingPath(typed: string, right: string) {
  const index = /\[\d*$/.test(typed) ? /^\d*\]/.exec(right)?.[0] ?? '' : ''
  const rest = /^(?:[\p{N}\p{L}_.-]|\[\d+\])*/u.exec(right.slice(index.length))?.[0] ?? ''
  return index.length + rest.length
}

export function tokenAt(text: string, caret: number, mode: InputMode) {
  const left = text.slice(0, caret)
  const right = text.slice(caret)
  if (mode === 'path') {
    return /^event(?:\.|$)/.test(left) ? { start: 0, end: text.length, query: indexedQuery(left), closedIndex: left.endsWith(']') } : null
  }
  const brace = left.lastIndexOf('{{')
  const fragment = brace < 0 ? '' : left.slice(brace + 2).trimStart()
  const path = /^event\.[\p{N}\p{L}_.-]*$/u
  const started = brace >= 0 && ('event'.startsWith(fragment) || path.test(indexedQuery(fragment)))
  const bare = !started && /(?:^|[^\p{N}\p{L}_$.])(event\.[\p{N}\p{L}_.[\]-]*)$/u.exec(left)
  if (!started && !bare) return null
  const typed = bare ? bare[1] : fragment
  const query = indexedQuery(typed)
  if (bare && !path.test(query)) return null
  const start = started ? brace : caret - typed.length
  if (mode === 'json' && inProperty(text, start)) return null
  let end = caret + remainingPath(typed, right)
  if (started) {
    const tail = text.slice(end)
    const closing = /^\s*\}{1,2}/.exec(tail)
    if (closing) {
      const prefix = text.slice(0, start)
      const valid = (suffix: string) => parseObject(prefix + '0' + suffix) ?? parseObject(prefix + '"":0' + suffix)
      if (mode !== 'json' || quoteStart(text, start) >= 0) end += closing[0].length
      else if (!valid(tail)) {
        const single = tail.indexOf('}') + 1
        end += valid(tail.slice(single)) ? single : closing[0].length
      }
    }
  }
  return { start, end, query, closedIndex: typed.endsWith(']') }
}

function surroundingObject(source: string, caret: number): Range {
  const opened: number[] = []
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted && char === '\\') i++
    else if (char === '"') quoted = !quoted
    else if (!quoted && char === '{') opened.push(i)
    else if (!quoted && char === '}') {
      const start = opened.pop()
      if (start !== undefined && start < caret && caret <= i) return { start, end: i + 1 }
    }
  }
  return { start: 0, end: source.length }
}

function addProperty(value: string, position: number, path: string, token: string) {
  const source = value.trim() ? value : '{}'
  const { start, end } = surroundingObject(source, position)
  const target = source.slice(start, end)
  const before = source.slice(0, position)
  const after = source.slice(position)
  const head = before.trimEnd().at(-1)
  const tail = after.trimStart()[0]
  const slot = (head === '{' || head === ',') && (tail === '"' || tail === '}')
  const trailingComma = head === ',' && tail === '}'
  const object = parseObject(trailingComma ? before.trimEnd().slice(start, -1) + '}' : target)
  if (!object) return null
  const field = path.split('.').at(-1) ?? 'value'
  let key = field
  for (let n = 2; Object.hasOwn(object, key); n++) key = field + '_' + n
  const multiline = target.includes('\n')
  const property = JSON.stringify(key) + (multiline ? ': ' : ':') + JSON.stringify(token)
  if (slot) {
    const left = before + property
    const inserted = left + (tail === '"' ? ',' : '') + after
    if (parseObject(inserted)) return { value: inserted, caret: left.length }
  }
  const prefix = source.slice(0, start + target.lastIndexOf('}')).trimEnd()
  const indent = multiline ? '\n' + (target.match(/\n([ \t]*)"/)?.[1] ?? '  ') : ''
  const left = prefix + (Object.keys(object).length ? ',' : '') + indent + property
  return { value: left + source.slice(prefix.length), caret: left.length }
}

function afterEscape(value: string, caret: number) {
  const quote = quoteStart(value, caret)
  if (quote < 0) return caret
  const text = value.slice(quote + 1, caret + 5)
  for (const match of text.matchAll(/\\(?:u[\da-fA-F]{4}|["\\/bfnrt])/g)) {
    const start = quote + 1 + match.index
    if (start >= caret) break
    if (start + match[0].length > caret) return start + match[0].length
  }
  return caret
}

export function complete(value: string, path: string, range: Range, mode: InputMode) {
  if (mode === 'path') return { value: path, caret: path.length }
  const token = '{{' + path + '}}'
  if (mode === 'text') {
    const left = value.slice(0, range.start) + token
    return { value: left + value.slice(range.end), caret: left.length }
  }

  const start = afterEscape(value, range.start)
  const end = range.end === range.start ? start : afterEscape(value, range.end)
  const before = value.slice(0, start)
  const after = value.slice(end)
  const opening = quoteStart(value, start)
  const quoted = opening >= 0
  const literal = quoted ? token : JSON.stringify(token)
  const left = before + literal
  const direct = { value: left + after, caret: left.length }
  const valid = !!parseObject(direct.value)

  if (start !== end && (before + after).trim() && parseObject(value)) {
    const single = quoted
      ? opening === quoteStart(value, end) && !inProperty(value, start)
      : !after.trimStart().startsWith(':') && parseJson(value.slice(start, end)) !== undefined
    if (!single || !valid) return addProperty(value, start, path, token) ?? direct
  }
  if (quoted) return inProperty(value, start) ? addProperty(value, start, path, token) ?? direct : direct
  if (valid) return direct

  const append = before + ',' + literal
  if (parseObject(append + after)) return { value: append + after, caret: append.length }
  const insert = left + ',' + after
  if (parseObject(insert)) return { value: insert, caret: left.length }
  return addProperty(before + after, start, path, token) ?? direct
}
