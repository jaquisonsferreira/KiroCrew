import { expect, it } from 'vitest'
import { createItem, implement, newSketch, tones } from './sketch'
import { appendBot, removeBot } from './eventGraph'

it('keeps drawings and comments when converting a sketch to an inactive flow', () => {
  const draft = newSketch('Planejamento')
  const note = createItem('note', 'lemon', [{ x: 22, y: 15 }])
  note.text = 'Verificar o pedido'
  const flow = implement({ ...draft, canvas: { ...draft.canvas, items: [note] } }, 'mate', note)
  expect(flow.steps).toEqual([{ bot: 'mate', prompt: note.text }])
  expect(flow.source).toBe('manual')
  expect(flow.active).toBe(false)
  expect(removeBot(appendBot(flow.canvas, 2), 3).items).toEqual([note])
  expect(draft.steps).toEqual([])
})

it('normalizes strokes and preserves arrow direction', () => {
  const arrow = createItem('arrow', 'sky', [
    { x: 220, y: 50 },
    { x: 20, y: 120 },
  ])
  expect(arrow.x).toBe(20)
  expect(arrow.points[0][0]).toBeGreaterThan(arrow.points[1][0])
  expect(arrow.width).toBe(200)
})

it('keeps saved note colors distinct and follows the active theme', () => {
  expect(Object.keys(tones)).toEqual(['lemon', 'peach', 'rose', 'violet', 'sky', 'mint', 'ink'])
  expect(tones.ink).toEqual(['var(--card)', 'var(--text)'])
  const palette = Object.values(tones)
  expect(new Set(palette.map(([fill]) => fill)).size).toBe(palette.length)
  expect(new Set(palette.map(([, stroke]) => stroke)).size).toBe(palette.length)
  for (const [name, [fill, stroke]] of Object.entries(tones)) {
    if (name === 'ink') continue
    expect(fill).toContain('var(--card)')
    expect(stroke).toContain('var(--text-strong)')
  }
})
