import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { OpenRouterCard, OpenRouterMeter } from '../pages/developer/OpenRouterCard'

vi.mock('../api/client', () => ({ api: {
  openRouterAccounts: vi.fn(async () => ({ active: 'work', accounts: ['work', 'home'] })),
  openRouterBalance: vi.fn(async () => ({ limit: 10, remaining: 0, usage: 10 })),
  openRouterModels: async () => ({ stale: true, models: [
    { model_name: 'openrouter/vendor/a', display_name: 'Modelo A' },
    { model_name: 'openrouter/deepseek/deepseek-v4.1-flash-1214', display_name: 'DeepSeek V4.1 Flash 1214' },
  ] }),
  patchConfig: vi.fn().mockResolvedValue({}),
  changeOpenRouter: vi.fn().mockResolvedValue({ active: 'home', accounts: ['work', 'home'] }),
} }))

afterEach(cleanup)

it('filters OpenRouter models by display name, keeps their provider prefix and switches accounts', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current /></QueryClientProvider>)
  const input = await screen.findByPlaceholderText('Buscar modelo do OpenRouter')
  fireEvent.change(input, { target: { value: 'Flash 1214' } })
  fireEvent.click(await screen.findByText('openrouter/deepseek/deepseek-v4.1-flash-1214'))
  expect(screen.queryByText('openrouter/vendor/a')).toBeNull()
  expect(screen.getByText(/última lista salva/)).toBeTruthy()
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledWith('agent.model', 'openrouter/deepseek/deepseek-v4.1-flash-1214'))
  fireEvent.click(await screen.findByText('Usar home'))
  await waitFor(() => expect(api.changeOpenRouter).toHaveBeenCalledWith({ action: 'select', name: 'home' }))
})

it('shows an exhausted key budget as zero', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterMeter collapsed /></QueryClientProvider>)
  expect(await screen.findByText('US$ 0,00')).toBeTruthy()
})

it('keeps small expenses visible when the key has no budget', async () => {
  vi.mocked(api.openRouterBalance).mockResolvedValueOnce({ limit: null, remaining: null, usage: 0.001039751 })
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterMeter collapsed={false} /></QueryClientProvider>)
  expect(await screen.findByText('Gasto US$ 0,00104')).toBeTruthy()
})

it('lets an owner browse the public catalog before saving a key', async () => {
  vi.mocked(api.openRouterAccounts).mockResolvedValueOnce({ active: '', accounts: [] })
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current={false} /></QueryClientProvider>)
  fireEvent.click(await screen.findByText('Explorar modelos'))
  const result = await screen.findByText('DeepSeek V4.1 Flash 1214')
  expect(result.closest('button')?.disabled).toBe(true)
})
