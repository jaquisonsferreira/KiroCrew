import type { EventCanvas, EventFlow, SketchItem, SketchKind, SketchColor } from '../api/client/config'
import { sketchTone } from '../components/canvas/canvasPaint'
import { appendBot, layout } from './eventGraph'

export type Point = { x: number; y: number }
export const strokes: SketchKind[] = ['arrow', 'line', 'marker', 'pen']
export const shapes: SketchKind[] = ['rectangle', 'circle', 'ellipse', 'diamond', 'triangle', 'inverted', 'star']
export const tones: Record<SketchColor, [string, string]> = {
  lemon: sketchTone('var(--warn)'),
  peach: sketchTone('var(--warn)', 'var(--danger)'),
  rose: sketchTone('var(--danger)'),
  violet: sketchTone('var(--aim)'),
  sky: sketchTone('var(--info)'),
  mint: sketchTone('var(--ok)'),
  ink: ['var(--card)', 'var(--text)'],
}
export function newSketch(name: string): EventFlow & { canvas: EventCanvas } {
  return {
    name,
    source: 'sketch',
    event: '',
    repos: [],
    branch: '',
    labels: [],
    humans: true,
    ready: true,
    active: false,
    path: '',
    equals: '',
    steps: [],
    canvas: layout([]),
  }
}

export function createItem(kind: SketchKind, color: SketchColor, path: Point[], text = ''): SketchItem {
  const start = path[0]
  const drawn = strokes.includes(kind)
  const xs = path.map((p) => p.x),
    ys = path.map((p) => p.y)
  let x = Math.min(...xs),
    y = Math.min(...ys)
  let width = Math.max(1, Math.max(...xs) - x),
    height = Math.max(1, Math.max(...ys) - y)
  if (!drawn && width < 9 && height < 9) {
    width =
      kind === 'sticker'
        ? 86
        : kind === 'note'
          ? 205
          : kind === 'text'
            ? 235
            : ['diamond', 'circle', 'star'].includes(kind)
              ? 166
              : 214
    height = kind === 'sticker' ? 86 : kind === 'text' ? 64 : kind === 'note' ? 176 : width === 166 ? 166 : 134
    x = start.x - width / 2
    y = start.y - height / 2
  } else if (!drawn) {
    width = Math.max(66, width)
    height = Math.max(46, height)
  }
  const points: [number, number][] = drawn
    ? path.map((p) => [
        Math.round(((p.x - x) / width) * 10000) / 10000,
        Math.round(((p.y - y) / height) * 10000) / 10000,
      ])
    : []
  return { id: crypto.randomUUID(), kind, color, x, y, width, height, text, points, comments: [] }
}

export function implement(flow: EventFlow, bot: string, item?: SketchItem) {
  const graph = flow.canvas ?? layout(flow.steps.map((_, i) => i + 1))
  const canvas = appendBot(graph, graph.positions.length - 1)
  if (flow.source === 'sketch' && graph.items?.length) {
    const x = Math.min(...graph.items.map((it) => it.x))
    const y = Math.max(...graph.items.map((it) => it.y + it.height)) + 120
    canvas.positions = layout([1]).positions.map((p) => ({ x: Math.min(98000, x) + p.x, y: Math.min(98000, y) + p.y }))
  }
  return {
    ...flow,
    canvas,
    source: flow.source === 'sketch' ? ('manual' as const) : flow.source,
    active: false,
    steps: [...flow.steps, { bot, prompt: item?.text ?? '' }],
  }
}
