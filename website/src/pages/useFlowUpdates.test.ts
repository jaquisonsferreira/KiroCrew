import { renderHook, act } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import { useFlowUpdates } from './useFlowUpdates'

it('refreshes after changes, falls back offline and stops on unmount', async () => {
  vi.useFakeTimers()
  const close = vi.fn()
  const socket = { close, onmessage: () => {}, onclose: () => {}, onopen: () => {} }
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        return socket
      }
    },
  )
  try {
    const refresh = vi.fn(async () => {})
    const { unmount } = renderHook(() => useFlowUpdates(refresh))
    await act(async () => {
      socket.onopen()
      await vi.advanceTimersByTimeAsync(200)
    })
    refresh.mockClear()
    await act(async () => {
      socket.onmessage()
      socket.onmessage()
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(async () => {
      socket.onclose()
      await vi.advanceTimersByTimeAsync(5500)
    })
    expect(refresh.mock.calls.length).toBeGreaterThan(1)
    unmount()
    expect(close).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('reconciles a change arriving just before a pending fetch finishes', async () => {
  vi.useFakeTimers()
  const socket = { close: vi.fn(), onmessage: () => {}, onopen: () => {} }
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        return socket
      }
    },
  )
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
    socket.onopen()
    socket.onmessage()
    finish()
    await vi.advanceTimersByTimeAsync(250)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
