import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { BotComputer } from './BotComputer'

beforeEach(() => {
  vi.stubGlobal(
    'WebSocket',
    class {
      onclose?: () => void
      constructor() {
        queueMicrotask(() => this.onclose?.())
      }
      close() {
        this.onclose?.()
      }
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
it('only starts a computer on explicit request with a selected context', async () => {
  const call = vi
    .spyOn(api, 'botComputer')
    .mockResolvedValue({ running: false, manual: false, contexts: { orbstack: 'local', server: 'remote' } })
  render(<BotComputer name="Mate" />)
  const button = await screen.findByRole('button', { name: 'Start desktop' })
  expect(call).toHaveBeenCalledTimes(1)
  fireEvent.click(button)
  await waitFor(() => expect(call).toHaveBeenCalledWith('Mate', { op: 'start', context: 'orbstack' }))
})

it('keeps the screen read-only until the owner takes control', async () => {
  const state = { running: true, manual: false, context: 'orbstack', contexts: { orbstack: 'local' } } as const
  const call = vi
    .spyOn(api, 'botComputer')
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, manual: true })
    .mockResolvedValueOnce(state)
  vi.spyOn(api, 'botScreen').mockResolvedValue({ image: 'eA==' })
  const send = vi.spyOn(api, 'botInput').mockResolvedValue({ ok: true })
  render(<BotComputer name="Mate" />)
  const screenButton = await screen.findByRole('button', { name: 'Isolated desktop' })
  expect(screenButton).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
  await waitFor(() => expect(screenButton).toBeEnabled())
  fireEvent.keyDown(screenButton, { key: 'Enter' })
  await waitFor(() => expect(send).toHaveBeenCalledWith('Mate', { op: 'key', key: 'Return' }))
  fireEvent.click(screen.getByRole('button', { name: 'Return to bot' }))
  await waitFor(() => expect(screenButton).toBeDisabled())
  expect(call).toHaveBeenLastCalledWith('Mate', { op: 'release' })
})

it('pauses the bot without stopping the desktop or enabling manual input', async () => {
  const state = { running: true, manual: false, context: 'local', contexts: { local: 'local' } } as const
  const call = vi
    .spyOn(api, 'botComputer')
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, paused: true })
    .mockResolvedValueOnce(state)
  vi.spyOn(api, 'botScreen').mockResolvedValue({ image: 'eA==' })
  render(<BotComputer name="Mate" compact />)
  fireEvent.click(await screen.findByRole('button', { name: 'Pause bot' }))
  const resume = await screen.findByRole('button', { name: 'Resume bot' })
  expect(call).toHaveBeenLastCalledWith('Mate', { op: 'pause' })
  expect(screen.getByRole('button', { name: 'Isolated desktop' })).toBeDisabled()
  fireEvent.click(resume)
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('Mate', { op: 'resume' }))
})

it('keeps view settings separate for each bot', async () => {
  const state = { running: true, manual: false, context: 'local', contexts: { local: 'local' } } as const
  vi.spyOn(api, 'botComputer').mockResolvedValue(state)
  vi.spyOn(api, 'botScreen').mockResolvedValue({ image: 'eA==' })
  const first = render(<BotComputer name="A" />)
  const toggle = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Desktop view' }))
    return screen.getByRole('checkbox', { name: 'Show bot cursor' })
  }
  fireEvent.click(await toggle())
  first.unmount()
  const second = render(<BotComputer name="B" />)
  expect(await toggle()).toBeChecked()
  second.unmount()
  render(<BotComputer name="A" />)
  expect(await toggle()).not.toBeChecked()
  localStorage.removeItem('kirocrew.desktop.view.A')
})

it('only arms automatic startup after the owner saves the selected target', async () => {
  const state = { running: false, manual: false, contexts: { local: 'local' } } as const
  const call = vi.spyOn(api, 'botComputer').mockResolvedValue(state)
  render(<BotComputer name="Mate" />)
  fireEvent.click(await screen.findByText('Resources and startup'))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Start when the bot requests the desktop' }))
  expect(call).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith('Mate', {
      op: 'configure',
      context: 'local',
      cpus: 2,
      memory: 2,
      idle: 30,
      auto: true,
    }),
  )
})
