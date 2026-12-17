import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { captureMockDefaults } from './mockDefaults'
import { ApiError } from '../api/apiError'
import { AccountProfiles } from '../pages/developer/AccountProfiles'
import type { ProfileList } from '../api/client/config'

vi.mock('../api/client', () => ({
  api: { accountLogin: vi.fn(), accountProfiles: vi.fn(), updateAccountProfile: vi.fn(), kirocrewConfig: async () => ({}) },
}))

const restoreApi = captureMockDefaults(api)
beforeEach(restoreApi)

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
  fireEvent.click(await screen.findByText('Use the terminal'))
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

it('shows the Codex device code and cancels the matching backup login', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, accounts: [pending] })
  const request = vi.mocked(api.accountLogin)
    .mockResolvedValueOnce({ state: 'starting', loginId: 'a' })
    .mockResolvedValueOnce({ state: 'waiting', loginId: 'a', url: 'https://auth.openai.com/codex/device', deviceCode: 'ABCD-12345' })
    .mockResolvedValueOnce({ state: 'cancelled', loginId: 'a' })
  show('codex')
  fireEvent.click(await screen.findByRole('button', { name: 'Connect account' }))
  await screen.findByText('ABCD-12345')
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://auth.openai.com/codex/device')
  expect(request).toHaveBeenCalledWith('codex', { action: 'start', id: 'one' })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByText('ABCD-12345')).toBeNull())
  expect(request).toHaveBeenCalledWith('codex', { action: 'cancel', id: 'one', loginId: 'a' })
})

it('submits a one-time code to the primary Claude flow and clears it on success', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue(empty)
  const request = vi.mocked(api.accountLogin)
    .mockResolvedValueOnce({ state: 'starting', loginId: 'b' })
    .mockResolvedValueOnce({ state: 'waiting', loginId: 'b', url: 'https://claude.ai/oauth/authorize?state=test' })
    .mockResolvedValueOnce({ state: 'connected', loginId: 'b' })
  show('claude')
  fireEvent.click(await screen.findByText('Sign in to primary account'))
  const field = await screen.findByLabelText('Code from Claude')
  fireEvent.change(field, { target: { value: 'example#state' } })
  fireEvent.click(screen.getByText('Submit code'))
  await screen.findByText('Connected')
  expect(request).toHaveBeenCalledWith('claude', { action: 'submit', id: 'primary', loginId: 'b', code: 'example#state' })
  expect(field).toHaveValue('')
  expect(screen.queryByRole('link')).toBeNull()
})

it('allows another attempt after expiration', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue(empty)
  vi.mocked(api.accountLogin)
    .mockResolvedValueOnce({ state: 'starting', loginId: 'c' })
    .mockResolvedValueOnce({ state: 'expired', loginId: 'c' })
  show('codex')
  fireEvent.click(await screen.findByText('Sign in to primary account'))
  await screen.findByText('Sign-in expired. Try again.')
  expect(screen.getByText('Sign in to primary account')).toBeEnabled()
})

it.each(['claude', 'codex'] as const)('shows an existing primary %s login before opening backups', async backend => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, primaryConnected: true })
  const login = vi.mocked(api.accountLogin)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountProfiles backend={backend} />
    </QueryClientProvider>,
  )
  expect(await screen.findByText('Connected')).toBeTruthy()
  expect(screen.getByText('Primary account')).toBeTruthy()
  expect(screen.queryByText('Sign in to primary account')).toBeNull()
  expect(screen.getByRole('button', { name: 'Switch account' })).toBeEnabled()
  expect(screen.getByText('Backup accounts').closest('details')).not.toHaveAttribute('open')
  expect(login).not.toHaveBeenCalled()
})

it('distinguishes an unavailable primary status from a connected account', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, primaryConnected: null })
  show('claude')
  expect(await screen.findByText('Could not verify the primary account.')).toBeTruthy()
  expect(screen.queryByText('Connected')).toBeNull()
})

it('preserves the connected primary account after cancelling a switch', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, primaryConnected: true })
  const login = vi.mocked(api.accountLogin)
    .mockResolvedValueOnce({ state: 'starting', loginId: 'switch' })
    .mockResolvedValueOnce({ state: 'waiting', loginId: 'switch', url: 'https://claude.ai/oauth/authorize?state=test' })
    .mockResolvedValueOnce({ state: 'cancelled', loginId: 'switch' })
  show('claude')
  fireEvent.click(await screen.findByRole('button', { name: 'Switch account' }))
  await screen.findByLabelText('Code from Claude')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await screen.findByText('Connected')).toBeTruthy()
  expect(login).toHaveBeenCalledWith('claude', { action: 'cancel', id: 'primary', loginId: 'switch' })
})

it('promotes a connected account ahead of the local login', async () => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, accounts: [enabled], order: ['primary', enabled.id] })
  vi.mocked(api.updateAccountProfile).mockResolvedValue({ ...empty, accounts: [enabled], order: [enabled.id, 'primary'] })
  show('claude')
  fireEvent.click(await screen.findByRole('button', { name: 'Make primary' }))
  await waitFor(() => expect(api.updateAccountProfile).toHaveBeenCalledWith('claude', { action: 'first', id: enabled.id }))
})

it.each(['kiro', 'kas'] as const)('offers the scoped terminal command for %s', async backend => {
  vi.mocked(api.accountProfiles).mockResolvedValue({ ...empty, accounts: [{ ...pending, command: 'isolated-login' }] })
  render(<QueryClientProvider client={new QueryClient()}><AccountProfiles backend={backend} /></QueryClientProvider>)
  fireEvent.click(screen.getByText('Backup accounts'))
  expect(await screen.findByText('isolated-login')).toBeVisible()
  expect(screen.queryByText('Sign in to primary account')).toBeNull()
})
