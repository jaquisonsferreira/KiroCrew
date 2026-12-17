import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState, useRef } from 'react'
import { api } from '../../api/client'
import type { DesktopStatus } from '../../api/client/config'

export type DesktopAction = { id: number; at: number; manual: boolean; op: string; x?: number; y?: number }
export type DesktopWindow = { x: number; y: number; width: number; height: number; app: string }
export type Quality = 'auto' | 'eco' | 'smooth'
type Report =
  | { state: { events: DesktopAction[]; manual: boolean; paused: boolean; running: boolean }; now: number }
  | { window: DesktopWindow | null }

export function useDesktopFeed(
  name: string,
  running: boolean,
  quality: Quality,
  sync: (status: Pick<DesktopStatus, 'manual' | 'paused' | 'running'>) => void,
) {
  const client = useQueryClient()
  const snapshot = useCallback(() => client.fetchQuery({
    queryKey: ['bot-screen', name],
    queryFn: () => api.botScreen(name),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  }), [client, name])
  const channel = useRef<WebSocket | null>(null)
  const [image, setImage] = useState('')
  const [offline, setOffline] = useState(false)
  const [events, setEvents] = useState<DesktopAction[]>([])
  const [area, setArea] = useState<DesktopWindow | null>(null)
  const [clock, setClock] = useState(0)
  const [live, setLive] = useState(false)
  useEffect(() => {
    setImage('')
    setOffline(false)
    setEvents([])
    setArea(null)
    setLive(false)
    if (!running) return
    let socket: WebSocket | undefined
    let timer: ReturnType<typeof setTimeout>
    let url = ''
    let generation = 0
    let syncTime = 0
    const ticker = setInterval(() => setClock(Date.now() + syncTime), 500)
    function disconnect() {
      generation++
      clearTimeout(timer)
      if (socket) socket.close()
      channel.current = null
      socket = undefined
      if (url) URL.revokeObjectURL(url)
      url = ''
    }
    function connect() {
      disconnect()
      const id = generation
      setLive(false)
      setArea(null)
      if (document.hidden) {
        setImage('')
        return
      }
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(
        protocol + '//' + location.host + '/api/bot-computer/live?' + new URLSearchParams({ name, quality }),
      )
      socket = ws
      ws.binaryType = 'blob'
      ws.onmessage = (message: MessageEvent<string | Blob>) => {
        if (id !== generation) return
        if (typeof message.data === 'string') {
          const report = JSON.parse(message.data) as Report
          if ('state' in report) {
            const { events, manual, paused, running } = report.state
            syncTime = report.now - Date.now()
            setClock(report.now)
            setEvents(events)
            sync({ manual, paused, running })
          } else setArea(report.window)
          return
        }
        const previous = url
        url = URL.createObjectURL(message.data.slice(0, message.data.size, 'image/png'))
        setImage(url)
        setLive(true)
        setOffline(false)
        if (previous) URL.revokeObjectURL(previous)
      }
      ws.onclose = () => {
        if (id !== generation) return
        setLive(false)
        setArea(null)
        setEvents([])
        async function fallback() {
          if (id !== generation) return
          try {
            const frame = await snapshot()
            if (id !== generation) return
            setImage('data:image/png;base64,' + frame.image)
            setOffline(false)
          } catch {
            if (id !== generation) return
            setImage('')
            setOffline(true)
          }
          if (id === generation) timer = setTimeout(connect, 1200)
        }
        void fallback()
      }
      ws.onerror = () => ws.close()
      channel.current = ws
    }
    connect()
    document.addEventListener('visibilitychange', connect)
    return () => {
      disconnect()
      clearInterval(ticker)
      document.removeEventListener('visibilitychange', connect)
    }
  }, [name, running, quality, sync, snapshot])
  function next() {
    if (image.startsWith('blob:') && channel.current?.readyState === WebSocket.OPEN) channel.current.send('next')
  }
  return { image, offline, events, area, clock, live, next }
}
