import type { EventCanvas } from '../api/client/config'

const column = 320
const row = 164

export function layout(parents: number[]): EventCanvas {
  const positions = [{ x: 0, y: 0 }, { x: column, y: 0 }, ...parents.map(() => ({ x: 0, y: 0 }))]
  let next = 0
  function visit(id: number, depth: number): number {
    const children = parents.flatMap((p, i) => (p === id ? [i + 2] : []))
    const ys = children.map((c) => visit(c, depth + 1))
    const y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : next++ * row
    positions[id] = { x: depth * column, y }
    return y
  }
  positions[0].y = visit(1, 1)
  return { positions, parents }
}

export function connect(graph: EventCanvas, from: number, to: number): EventCanvas {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 1 ||
    to < 2 ||
    Math.max(from, to) >= graph.positions.length ||
    graph.parents[to - 2] === from
  )
    return graph
  for (let id = from; id > 1; id = graph.parents[id - 2]) if (id === to) return graph
  return { ...graph, parents: graph.parents.map((p, i) => (i + 2 === to ? from : p)) }
}

export function appendBot(graph: EventCanvas, from: number): EventCanvas {
  const parent = graph.positions[from]
  const point = { x: parent.x + column, y: parent.y }
  while (graph.positions.some((p) => Math.abs(p.x - point.x) < 282 && Math.abs(p.y - point.y) < 145)) point.y += row
  const parents = [...graph.parents, from]
  return {
    ...graph,
    ...(point.x > 100000 || point.y > 100000 ? layout(parents) : { positions: [...graph.positions, point], parents }),
  }
}

export function removeBot(graph: EventCanvas, id: number): EventCanvas {
  const parents = graph.parents
    .filter((_, i) => i + 2 !== id)
    .map((p) => (p === id ? graph.parents[id - 2] : p))
    .map((p) => (p > id ? p - 1 : p))
  const remap = (ids?: string[]) =>
    ids?.filter((key) => key !== String(id)).map((key) => (Number(key) > id ? String(Number(key) - 1) : key))
  return {
    ...graph,
    positions: graph.positions.filter((_, i) => i !== id),
    parents,
    locked: remap(graph.locked),
    layers: remap(graph.layers),
  }
}
