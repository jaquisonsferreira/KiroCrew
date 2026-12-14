import { expect, it } from 'vitest'
import { layout, connect, removeBot, appendBot } from './eventGraph'

it('supports branches, refuses cycles and preserves positions', () => {
  const start = layout([1, 2, 3])
  expect(start.positions[2].x).toBeGreaterThan(start.positions[1].x)
  expect(connect(start, 4, 2)).toBe(start)
  const next = connect(start, 2, 4)
  expect(next.parents).toEqual([1, 2, 2])
  expect(next.positions).toEqual(start.positions)
  const arranged = layout(next.parents)
  expect(arranged.positions[3].y).not.toBe(arranged.positions[4].y)
  expect(removeBot(arranged, 2).parents).toEqual([1, 1])
  expect(appendBot(arranged, 2).parents).toEqual([1, 2, 2, 2])
  expect(new Set(appendBot(arranged, 2).positions.map((p) => JSON.stringify(p))).size).toBe(6)
})
