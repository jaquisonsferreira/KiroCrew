import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { ApiError } from '../api/apiError'
import { AccountProfiles } from '../pages/developer/AccountProfiles'
import type { ProfileList } from '../api/client/config'

vi.mock('../api/client', () => ({
  api: { accountProfiles: vi.fn(), updateAccountProfile: vi.fn(), kirocrewConfig: async () => ({}) },
}))

const empty: ProfileList = { accounts: [], overridden: false, limit: 12 }
const pending = { id: 'one', label: 'Office', enabled: false, command: 'codex login' }
const enabled = { ...pending, enabled: true, command: null }

function show(backend: 'codex' | 'claude') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountProfiles backend={backend} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByText('Backup accounts'))
}

it('adds a profile, retains login instructions on failure and verifies before activation', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue(empty)
  const change = vi.mocked(api.updateAccountProfile)
    .mockResolvedValueOnce({ ...empty, accounts: [pending] })
    .mockRejectedValueOnce(new ApiError(400, 'login', '{"code":"login"}'))
    .mockResolvedValueOnce({ ...empty, accounts: [enabled] })
    .mockResolvedValueOnce(empty)
  show('codex')
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: ' Office ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  await screen.findByText('codex login')
  expect(change).toHaveBeenCalledWith('codex', { action: 'add', label: 'Office' })
  fireEvent.click(screen.getByText('Verify and enable'))
  await screen.findByText(/Check the login/)
  expect(screen.queryByText('Enabled')).toBeNull()
  fireEvent.click(screen.getByText('Verify and enable'))
  await screen.findByText('Enabled')
  expect(change).toHaveBeenCalledWith('codex', { action: 'enable', id: 'one' })
  expect(screen.queryByText('codex login')).toBeNull()
  fireEvent.click(screen.getByText('Unlink'))
  await waitFor(() => expect(screen.queryByText('Office')).toBeNull())
})

it('changes priority and pauses a Claude profile without switching providers', async () => {
  const second = { ...enabled, id: 'two', label: 'Second' }
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, accounts: [enabled, second] })
  const change = vi.mocked(api.updateAccountProfile)
    .mockResolvedValueOnce({ ...empty, accounts: [second, enabled] })
    .mockResolvedValueOnce({ ...empty, accounts: [{ ...second, enabled: false, command: 'claude auth login' }, enabled] })
  show('claude')
  fireEvent.click(await screen.findByRole('button', { name: 'Move up' }))
  await waitFor(() => expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Second'))
  expect(change).toHaveBeenCalledWith('claude', { action: 'up', id: 'two' })
  fireEvent.click(screen.getAllByText('Pause')[0])
  await screen.findByText('claude auth login')
  expect(change).toHaveBeenCalledWith('claude', { action: 'pause', id: 'two' })
})
