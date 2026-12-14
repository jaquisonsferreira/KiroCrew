import { saveBlob } from '../utils/download'
import { SketchNode, useSketch, type ArtNode } from './SketchBoard'
import type { SketchItem } from '../api/client/config'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Background,
  ViewportPortal,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Download, LayoutGrid, Maximize, Minus, Plus, Map as MapIcon, Undo2, Redo2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EventCanvas } from '../api/client/config'
import { connect, layout } from './eventGraph'

type Block = { title: string; detail: string; icon: ReactNode; kind: string }
type FlowNode = Node<Block & { open: () => void; add?: () => void }, 'block'>
const control =
  'grid place-items-center rounded-lg w-8 h-8 hover:bg-accent-subtle hover:text-accent disabled:opacity-35 disabled:cursor-default'
const toolbar = 'flex items-center gap-1 bg-card p-1 border border-border rounded-xl shadow-sm text-text'
const fitOptions = { padding: 0.19, maxZoom: 1.1 }
const width = 236
const height = 112

function Card({ id, data, selected }: NodeProps<FlowNode>) {
  const { t } = useTranslation()
  const index = Number(id)
  return (
    <div
      className={
        'relative h-full rounded-2xl border bg-card shadow-sm transition-colors ' +
        (selected ? 'border-accent ring-[3px] ring-accent/15' : 'border-border-strong hover:border-accent')
      }
    >
      {index > 0 && (
        <Handle
          id="in"
          type="target"
          position={Position.Left}
          isConnectable={index > 1}
          style={{ width: 14, height: 14, background: 'var(--card)', border: '3px solid var(--accent)' }}
        />
      )}
      <button
        aria-pressed={selected}
        aria-label={data.title + ' ' + data.detail}
        onClick={data.open}
        className="flex flex-col w-full h-full cursor-grab active:cursor-grabbing text-left px-4 py-3 rounded-2xl text-text"
      >
        <span className="flex items-center gap-2 w-full text-[11px] font-semibold tracking-wide text-muted">
          <span
            className={
              'p-1.5 rounded-lg ' +
              (index === 0
                ? 'bg-ok-subtle text-ok-text'
                : index === 1
                  ? 'bg-warn-subtle text-warn'
                  : 'bg-accent-subtle text-accent')
            }
          >
            {data.icon}
          </span>
          {data.kind}
        </span>
        <strong className="truncate max-w-full text-[15px] mt-2">{data.title}</strong>
        <span className="truncate max-w-full text-[12px] mt-0.5 text-muted">{data.detail}</span>
      </button>
      {data.add && (
        <button
          className="cursor-pointer absolute top-3 right-3 rounded-lg border border-border bg-bg p-1 hover:border-accent hover:text-accent"
          onClick={data.add}
          title={t('flows.branchAfter', { name: data.title })}
          aria-label={t('flows.branchAfter', { name: data.title })}
        >
          <Plus size={15} />
        </button>
      )}
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        isConnectable={index > 0}
        style={{ width: 14, height: 14, border: '2px solid var(--card)', background: 'var(--accent)' }}
      />
    </div>
  )
}
const nodeTypes = { block: Card, art: SketchNode }
type Props = {
  blocks: Block[]
  promote: (item?: SketchItem) => void
  canAdd: boolean
  graph: EventCanvas
  selected: number
  open: (id: number) => void
  add: (from: number) => void
  change: (graph: EventCanvas) => void
}

function Board({ blocks, graph, selected, open, add, change, promote, canAdd }: Props) {
  const { t, i18n } = useTranslation()
  const { fitView, zoomIn, zoomOut, getNodes, getNodesBounds } = useReactFlow<FlowNode | ArtNode>()
  const { zoom } = useViewport()
  const root = useRef<HTMLDivElement>(null)
  const [exporting, rendering] = useState(false)
  const [exportError, report] = useState(false)
  const exportBoard = async () => {
    const viewport = root.current?.querySelector<HTMLElement>('.react-flow__viewport')
    if (!viewport) return
    rendering(true)
    report(false)
    try {
      const { toBlob } = await import('html-to-image')
      const bounds = getNodesBounds(getNodes())
      const scale = Math.min(2, 4096 / (Math.max(bounds.width, bounds.height) + 100))
      const width = Math.ceil((bounds.width + 100) * scale)
      const height = Math.ceil((bounds.height + 100) * scale)
      const blob = await toBlob(viewport, {
        width,
        height,
        pixelRatio: 1,
        skipFonts: true,
        backgroundColor: getComputedStyle(viewport.closest('.react-flow') ?? viewport).backgroundColor,
        style: {
          transformOrigin: 'top left',
          transform: 'scale(' + scale + ') translate(' + (50 - bounds.x) + 'px,' + (50 - bounds.y) + 'px)',
        },
        filter: (el) => !el.classList?.contains('react-flow__resize-control'),
      })
      if (!blob) throw new Error('empty_board_image')
      await saveBlob(blob, 'workflow.png')
    } catch {
      report(true)
    } finally {
      rendering(false)
    }
  }
  const [initialFit] = useState(() => blocks.length > 0 || Boolean(graph.items?.length))
  const [map, toggleMap] = useState(true)
  const [past, remember] = useState<EventCanvas[]>([])
  const [future, redo] = useState<EventCanvas[]>([])
  const [drag, move] = useState<EventCanvas>()
  const positions = drag?.positions ?? graph.positions
  const fit = () => void fitView({ ...fitOptions, duration: 240 })
  useEffect(() => {
    remember([])
    redo([])
    move(undefined)
    if (!blocks.length && !initialFit) return
    const timer = setTimeout(() => void fitView({ ...fitOptions, duration: 220 }), 90)
    return () => clearTimeout(timer)
  }, [blocks.length, fitView, initialFit])
  const commit = (next: EventCanvas) => {
    if (next === graph) return
    remember((values) => [...values.slice(-29), graph])
    redo([])
    change(next)
  }
  const blank = blocks.length === 0
  const sketch = useSketch({ graph, commit, change, open, promote, blank, selected, canAdd })
  const nodes: FlowNode[] = blocks.map((block, i) => ({
    id: String(i),
    type: 'block',
    dragHandle: '.cursor-grab',
    position: positions[i],
    width,
    height,
    selected: selected === i,
    data: { ...block, open: () => open(i), add: i > 0 && blocks.length < 10 ? () => add(i) : undefined },
  }))
  const edges = (blank ? [] : [0, ...graph.parents]).map((parent, i) => ({
    id: parent + '-' + (i + 1),
    source: String(parent),
    target: String(i + 1),
    style: { stroke: selected === i + 1 || selected === parent ? 'var(--accent)' : 'var(--muted)', strokeWidth: 2 },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: selected === i + 1 || selected === parent ? 'var(--accent)' : 'var(--muted)',
    },
  }))
  const action = (key: string, icon: ReactNode, fn: () => void, disabled = false) => (
    <button
      className={control}
      aria-label={t('flows.' + key)}
      title={t('flows.' + key)}
      onClick={fn}
      disabled={disabled}
    >
      {icon}
    </button>
  )
  return (
    <ReactFlow<FlowNode | ArtNode>
      ref={root}
      nodes={[...sketch.nodes, ...nodes]}
      edges={edges}
      nodeTypes={nodeTypes}
      fitView={initialFit}
      fitViewOptions={fitOptions}
      minZoom={0.12}
      maxZoom={2.5}
      nodeExtent={[
        [-99000, -99000],
        [99000, 99000],
      ]}
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      onPaneClick={() => {
        sketch.clear()
        open(-2)
      }}
      onConnect={({ source, target }) => commit(connect(graph, Number(source), Number(target)))}
      isValidConnection={({ source, target }) => connect(graph, Number(source), Number(target)) !== graph}
      onNodeDrag={(_, n) =>
        n.type === 'art'
          ? sketch.drag({ ...n.data.item, ...n.position }, false)
          : move({ ...graph, positions: graph.positions.map((p, i) => (String(i) === n.id ? n.position : p)) })
      }
      onNodeDragStop={(_, n) => {
        if (n.type === 'art') {
          sketch.drag({ ...n.data.item, ...n.position }, true)
          return
        }
        move(undefined)
        commit({ ...graph, positions: graph.positions.map((p, i) => (String(i) === n.id ? n.position : p)) })
      }}
      style={{ background: 'var(--bg)' }}
    >
      {sketch.tools}
      <ViewportPortal>{sketch.preview}</ViewportPortal>
      <Background gap={22} size={1.2} color="var(--border-strong)" />
      {exportError && (
        <Panel position="top-center" className={toolbar}>
          <span role="alert">{t('flows.exportError')}</span>
        </Panel>
      )}
      <Panel position="top-left" className={toolbar}>
        {action(
          'exportBoard',
          <Download size={16} />,
          () => void exportBoard(),
          exporting || (!blocks.length && !sketch.nodes.length),
        )}
        {action(
          'undo',
          <Undo2 size={16} />,
          () => {
            change(past[past.length - 1])
            remember(past.slice(0, -1))
            redo([...future, graph])
          },
          !past.length,
        )}
        {action(
          'redo',
          <Redo2 size={16} />,
          () => {
            change(future[future.length - 1])
            redo(future.slice(0, -1))
            remember([...past, graph])
          },
          !future.length,
        )}
        {!blank &&
          action('tidy', <LayoutGrid size={16} />, () => {
            commit({ ...graph, ...layout(graph.parents) })
            requestAnimationFrame(fit)
          })}
      </Panel>
      <Panel position="top-right">
        <button
          disabled={blocks.length >= 10 || !canAdd}
          className="inline-flex items-center gap-2 py-2 px-3 rounded-xl bg-card shadow-sm border border-border hover:text-accent disabled:opacity-40"
          onClick={() => (blank ? promote() : add(selected >= 1 ? selected : blocks.length - 1))}
        >
          <Plus size={16} />
          {t(blank ? 'flows.implement' : 'flows.addBot')}
        </button>
      </Panel>
      <Panel position="bottom-left" className={toolbar}>
        {action('zoomOut', <Minus size={16} />, () => void zoomOut())}
        <span className="w-12 text-center text-xs tabular-nums">
          {zoom.toLocaleString(i18n.language, { style: 'percent' })}
        </span>
        {action('zoomIn', <Plus size={16} />, () => void zoomIn())}
        {action('fit', <Maximize size={16} />, fit)}
        {action('map', <MapIcon size={16} />, () => toggleMap(!map))}
      </Panel>
      {map && (
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          className="hidden md:block shadow-sm border border-border rounded-xl overflow-hidden"
          style={{ width: 142, height: 86, background: 'var(--card)', bottom: 15 }}
          nodeColor="var(--accent)"
          maskColor="var(--accent-subtle)"
        />
      )}
    </ReactFlow>
  )
}

export default function EventBoard(props: Props) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  )
}
