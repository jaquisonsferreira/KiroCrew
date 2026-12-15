import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { OpenCodeProviders } from '../pages/developer/OpenCodeProviders'

vi.mock('../api/client', () => ({ api: {
  openRouterAccounts: vi.fn(async () => ({ accounts: [], active: '' })),
  openCodeProviders: vi.fn(async () => ({ accounts: [], names: { mimo: 'Xiaomi MiMo', deepseek: 'DeepSeek' }, presets: { mimo: 'https://api.xiaomimimo.com/v1', deepseek: 'https://api.deepseek.com' } })),
  discoverOpenCodeModels: vi.fn(async () => ({ models: ['example'] })),
  changeOpenCodeProvider: vi.fn(async () => ({ accounts: [], presets: {} })),
} }))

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
