import { renderHook, act } from '@testing-library/react'
import { afterEach, it, expect, vi } from 'vitest'
import { useFlowUpdates } from './useFlowUpdates'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function trackSockets() {
  const sockets: Connection[] = []
  class Connection {
    close = vi.fn()
    onopen = vi.fn()
    onmessage = vi.fn()
    onclose = vi.fn()
    constructor() {
      sockets.push(this)
    }
  }
  vi.stubGlobal('WebSocket', Connection)
  return sockets
}

it('refreshes after changes, falls back offline and stops on unmount', async () => {
  vi.useFakeTimers()
  const sockets = trackSockets()
  const refresh = vi.fn(async () => {})
  const { unmount } = renderHook(() => useFlowUpdates(refresh))
  await act(async () => {
    sockets[0].onopen()
    await vi.advanceTimersByTimeAsync(200)
  })
  refresh.mockClear()
  await act(async () => {
    sockets[0].onmessage()
    sockets[0].onmessage()
    await vi.advanceTimersByTimeAsync(300)
  })
  expect(refresh).toHaveBeenCalledTimes(1)
  await act(async () => {
    sockets[0].onclose()
    await vi.advanceTimersByTimeAsync(5500)
  })
  expect(refresh.mock.calls.length).toBeGreaterThan(1)
  unmount()
  expect(sockets.at(-1)?.close).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('reconciles a change arriving just before a pending fetch finishes', async () => {
  vi.useFakeTimers()
  const sockets = trackSockets()
  let finish = () => {}
  const refresh = vi
    .fn(async () => {})
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
  const { unmount } = renderHook(() => useFlowUpdates(refresh))
  try {
    sockets[0].onopen()
    sockets[0].onmessage()
    finish()
    await vi.advanceTimersByTimeAsync(250)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
  }
})

it('keeps the offline poll on schedule when live connections fail before opening', async () => {
  vi.useFakeTimers()
  const sockets = trackSockets()
  const refresh = vi.fn(async () => undefined)
  const { unmount } = renderHook(() => useFlowUpdates(refresh))
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30)
      sockets[0].onclose()
      await vi.advanceTimersByTimeAsync(1100)
      sockets[1].onclose()
      await vi.advanceTimersByTimeAsync(2500)
      sockets[2].onclose()
      await vi.advanceTimersByTimeAsync(1369)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
  }
})

it.each(['pending', 'settled'])('keeps the first list fresh when the socket opens with the request %s', async (state) => {
  vi.useFakeTimers()
  const sockets = trackSockets()
  const refresh = vi.fn(async () => undefined)
  const { unmount } = renderHook(() => useFlowUpdates(refresh))
  try {
    await act(async () => {
      if (state === 'settled') await vi.advanceTimersByTimeAsync(0)
      sockets[0].onopen()
      await vi.advanceTimersByTimeAsync(4999)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(refresh).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(59999) })
    expect(refresh).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(refresh).toHaveBeenCalledTimes(3)
    await act(async () => {
      sockets[0].onclose()
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(refresh).toHaveBeenCalledTimes(4)
    await act(async () => {
      sockets[1].onopen()
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(refresh).toHaveBeenCalledTimes(5)
  } finally {
    unmount()
  }
})
