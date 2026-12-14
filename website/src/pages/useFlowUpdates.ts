import { useEffect } from 'react'

export function useFlowUpdates(refresh: () => Promise<void>) {
  useEffect(() => {
    let disposed = false
    let busy = false
    let pending = false
    let online = false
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
    async function update() {
      if (disposed) return
      pending = false
      busy = true
      try {
        await refresh()
      } finally {
        busy = false
        schedule(pending ? 100 : online ? 60000 : 5000)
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
        schedule(50)
      }
      socket.onmessage = changed
      socket.onclose = () => {
        if (disposed) return
        online = false
        schedule(100)
        reconnect = window.setTimeout(connect, delay)
        delay = Math.min(30000, delay * 2)
      }
    }
    void update()
    connect()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(reconnect)
      socket?.close()
    }
  }, [refresh])
}
