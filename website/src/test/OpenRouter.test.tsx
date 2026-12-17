import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { i18next } from '../i18n/all'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { captureMockDefaults } from './mockDefaults'
import { OpenRouterCard, OpenRouterMeter } from '../pages/developer/OpenRouterCard'

vi.mock('../api/client', () => ({ api: {
  openRouterAccounts: vi.fn(async () => ({ active: 'work', accounts: ['work', 'home'] })),
  openRouterBalance: vi.fn(async () => ({ limit: 10, remaining: 0, usage: 10 })),
  openRouterModels: vi.fn(async () => ({ stale: true, models: [
    { model_name: 'openrouter/vendor/a', display_name: 'Modelo A' },
    { model_name: 'openrouter/deepseek/deepseek-v4.1-flash-1214', display_name: 'DeepSeek V4.1 Flash 1214' },
  ] })),
  patchConfig: vi.fn().mockResolvedValue({}),
  changeOpenRouter: vi.fn().mockResolvedValue({ active: 'home', accounts: ['work', 'home'] }),
} }))

const restoreApi = captureMockDefaults(api)
beforeEach(restoreApi)

afterEach(async () => {
  cleanup()
  await i18next.changeLanguage('en')
})

it('filters OpenRouter models by display name, keeps their provider prefix and switches accounts', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current /></QueryClientProvider>)
  const input = await screen.findByPlaceholderText('Search OpenRouter models')
  fireEvent.change(input, { target: { value: 'Flash 1214' } })
  fireEvent.click(await screen.findByText('openrouter/deepseek/deepseek-v4.1-flash-1214'))
  expect(screen.queryByText('openrouter/vendor/a')).toBeNull()
  expect(screen.getByText(/last saved list/)).toBeTruthy()
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledWith('agent.model', 'openrouter/deepseek/deepseek-v4.1-flash-1214'))
  fireEvent.click(await screen.findByText('Use home'))
  await waitFor(() => expect(api.changeOpenRouter).toHaveBeenCalledWith({ action: 'select', name: 'home' }))
})

it('shows an exhausted key budget as zero', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterMeter collapsed /></QueryClientProvider>)
  expect(await screen.findByText('$0.00')).toBeTruthy()
})

it('keeps small expenses visible when the key has no budget', async () => {
  vi.mocked(api.openRouterBalance).mockResolvedValueOnce({ limit: null, remaining: null, usage: 0.001039751 })
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterMeter collapsed={false} /></QueryClientProvider>)
  expect((await screen.findByText('Spent $0.00104')).closest('[title]')).toHaveClass('text-[13px]')
})

it('lets an owner browse the public catalog before saving a key', async () => {
  vi.mocked(api.openRouterAccounts).mockResolvedValueOnce({ active: '', accounts: [] })
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current={false} /></QueryClientProvider>)
  fireEvent.click(await screen.findByText('Browse models'))
  const result = await screen.findByText('DeepSeek V4.1 Flash 1214')
  expect(result.closest('button')?.disabled).toBe(true)
})

it('keeps account errors separate from successful updates and hides diagnostics', async () => {
  vi.mocked(api.changeOpenRouter).mockRejectedValueOnce(new Error('private details'))
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current={false} /></QueryClientProvider>)
  fireEvent.click(await screen.findByText('Use home'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not update')
  expect(screen.queryByText(/private details/)).toBeNull()
  fireEvent.click(screen.getByText('Use home'))
  expect(await screen.findByRole('status')).toHaveTextContent('Accounts updated')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('reports catalog and account query failures as alerts', async () => {
  vi.mocked(api.openRouterAccounts).mockRejectedValueOnce(new Error('offline'))
  vi.mocked(api.openRouterModels).mockRejectedValueOnce(new Error('offline'))
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current /></QueryClientProvider>)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load accounts')
  fireEvent.click(screen.getByText('Browse models'))
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2))
})

it('uses Portuguese controls and preserves the account name', async () => {
  await i18next.changeLanguage('pt')
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current /></QueryClientProvider>)
  expect(await screen.findByText('Usar home')).toBeEnabled()
  expect(screen.getByPlaceholderText('Buscar modelo do OpenRouter')).toBeInTheDocument()
})

it('requires confirmation before removing a named account', async () => {
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current={false} /></QueryClientProvider>)
  fireEvent.click((await screen.findAllByText('Remove'))[0])
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('Remove the key for “work” from the vault?')
  expect(api.changeOpenRouter).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByText('Remove'))
  await waitFor(() => expect(api.changeOpenRouter).toHaveBeenCalledWith({ action: 'remove', name: 'work' }))
})

it('shows a failed model change as an alert without exposing the failure payload', async () => {
  vi.mocked(api.patchConfig).mockRejectedValueOnce(new Error('private details'))
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current /></QueryClientProvider>)
  fireEvent.click(await screen.findByText('openrouter/vendor/a'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the model')
  expect(screen.queryByText(/private details/)).toBeNull()
})

it('keeps a rejected account draft and clears it only after a successful retry', async () => {
  const change = vi.mocked(api.changeOpenRouter).mockRejectedValueOnce(new Error('offline'))
  render(<QueryClientProvider client={new QueryClient()}><OpenRouterCard current={false} /></QueryClientProvider>)
  const name = screen.getByLabelText('Account name')
  const key = screen.getByLabelText('OpenRouter key')
  const add = screen.getByRole('button', { name: 'Add and activate' })
  fireEvent.change(name, { target: { value: 'studio' } })
  fireEvent.change(key, { target: { value: 'synthetic-value' } })
  fireEvent.click(add)
  await screen.findByRole('alert')
  expect(name).toHaveValue('studio')
  expect(key).toHaveValue('synthetic-value')
  fireEvent.click(add)
  await waitFor(() => expect(name).toHaveValue(''))
  expect(key).toHaveValue('')
  expect(change).toHaveBeenLastCalledWith({ action: 'add', name: 'studio', key: 'synthetic-value' })
})
