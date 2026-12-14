import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { BotPermissions } from './BotPermissions'

const policy = {
  history: 'all',
  live: 'read',
  owner: 'off',
  peers: null,
  workspaces: null,
  workers: 'manage',
  create: true,
  schedules: 'manage',
} as const
const record = {
  bot: 'mate',
  bots: { mate: 'Mate', second: 'Second' },
  workspaces: ['default', 'work'],
  policy,
  revision: 'v1',
  approval: '',
}
afterEach(() => vi.restoreAllMocks())
function setup() {
  vi.spyOn(api, 'botPermissions').mockResolvedValue(record)
  const save = vi.spyOn(api, 'saveBotPermissions').mockResolvedValue(record)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BotPermissions name="Mate" />
    </QueryClientProvider>,
  )
  return save
}
it('stages and saves scope changes only for the selected bot', async () => {
  const save = setup()
  fireEvent.click(await screen.findByRole('combobox', { name: 'Other bots' }))
  fireEvent.click(await screen.findByRole('option', { name: 'Selected' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Second' }))
  expect(screen.queryByRole('checkbox', { name: 'Mate' })).toBeNull()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith('mate', { ...policy, peers: ['second'] }, 'v1'))
})
it('removes owner intervention when reading open chats is disabled', async () => {
  const save = setup()
  fireEvent.click(await screen.findByRole('combobox', { name: 'My chats' }))
  fireEvent.click(await screen.findByRole('option', { name: 'Ask every time' }))
  fireEvent.click(screen.getByRole('combobox', { name: 'Open sessions' }))
  fireEvent.click(await screen.findByRole('option', { name: 'No access' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith('mate', { ...policy, live: 'off' }, 'v1'))
})
