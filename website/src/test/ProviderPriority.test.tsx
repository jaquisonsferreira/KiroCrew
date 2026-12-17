import { ApiError } from '../api/apiError'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { captureMockDefaults } from './mockDefaults'
import { OpenCodeProviders } from '../pages/developer/OpenCodeProviders'

vi.mock('../api/client', () => ({ api: {
  openRouterAccounts: vi.fn(async () => ({ accounts: [], active: '' })),
  openCodeProviders: vi.fn(async () => ({ accounts: [], names: { mimo: 'Xiaomi MiMo', deepseek: 'DeepSeek' }, presets: { mimo: 'https://api.xiaomimimo.com/v1', deepseek: 'https://api.deepseek.com' } })),
  discoverOpenCodeModels: vi.fn(async () => ({ models: ['example'] })),
  changeOpenCodeProvider: vi.fn(async () => ({ accounts: [], presets: {} })),
} }))

const restoreApi = captureMockDefaults(api)
beforeEach(restoreApi)

it('fetches models for the selected endpoint and clears credentials on provider change', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenCodeProviders current /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const url = screen.getByLabelText('Base URL')
  const key = screen.getByLabelText('API key')
  fireEvent.click(screen.getByText('token-plan-sgp'))
  fireEvent.change(key, { target: { value: 'synthetic' } })
  fireEvent.click(screen.getByText('Fetch models'))
  await waitFor(() => expect(api.discoverOpenCodeModels).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://token-plan-sgp.xiaomimimo.com/v1', key: 'synthetic' })))
  fireEvent.click(await screen.findByRole('button', { name: 'example' }))
  expect(screen.getByLabelText('Model ID')).toHaveValue('example')
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Provider' }), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: 'DeepSeek' }))
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveFocus())
  expect(key).toHaveValue('')
  expect(url).toHaveValue('https://api.deepseek.com')
  expect(screen.queryByText('example')).toBeNull()
})

it('distinguishes MiMo suggestions from a successful account lookup', async () => {
  vi.mocked(api.discoverOpenCodeModels).mockRejectedValueOnce(new ApiError(502, 'failed', '{"code":"provider_auth_failed"}'))
  render(<QueryClientProvider client={new QueryClient()}><OpenCodeProviders current /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  fireEvent.click(screen.getByText('token-plan-cn'))
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'synthetic' } })
  fireEvent.click(screen.getByText('Fetch models'))
  expect(await screen.findByText(/Check the API key and region/)).toBeVisible()
  expect(screen.getByText(/MiMo suggestions/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'mimo-v2.6-pro' }))
  expect(screen.getByLabelText('Model ID')).toHaveValue('mimo-v2.6-pro')
  expect(screen.getByLabelText('API key')).toHaveValue('synthetic')
  expect(api.changeOpenCodeProvider).not.toHaveBeenCalled()
})
