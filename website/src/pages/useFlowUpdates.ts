import { useEffect } from 'react'

export const offlinePollMs = 5000

export function useFlowUpdates(refresh: (initial: boolean) => Promise<void>) {
  useEffect(() => {
    let disposed = false
    let busy = false
    let pending = false
    let online = false
    let connectedBefore = false
    let delay = 1000
    let socket: WebSocket | undefined
    let reconnect: number | undefined
    let timer: number | undefined
    function schedule(ms: number) {
      if (disposed) return
      if (busy) {
        pending = true
        return
      }
      window.clearTimeout(timer)
      timer = window.setTimeout(update, ms)
    }
    async function update(initial = false) {
      if (disposed) return
      pending = false
      busy = true
      const startedOnline = online
      try {
        await refresh(initial)
      } finally {
        busy = false
        schedule(pending ? 100 : startedOnline && online ? 60000 : offlinePollMs)
        pending = false
      }
    }
    function changed() {
      if (!pending) schedule(100)
      pending = true
    }
    function connect() {
      if (disposed || typeof WebSocket === 'undefined') return
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${protocol}://${location.host}/api/event-flows/live`)
      socket.onopen = () => {
        online = true
        delay = 1000
        if (connectedBefore) schedule(50)
        connectedBefore = true
      }
      socket.onmessage = changed
      socket.onclose = () => {
        if (disposed) return
        if (online) schedule(100)
        online = false
        reconnect = window.setTimeout(connect, delay)
        delay = Math.min(30000, delay * 2)
      }
    }
    void update(true)
    connect()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(reconnect)
      socket?.close()
    }
  }, [refresh])
}
