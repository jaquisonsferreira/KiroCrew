import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../../api/client'
import type { OpenRouterChange } from '../../api/client/config'

const accountsKey = ['openrouter', 'accounts']
const field = 'min-w-0 rounded-lg border border-border bg-transparent px-2 py-1.5 text-sm'
const button = 'rounded-lg border border-border px-2 py-1 text-sm hover:bg-hover disabled:opacity-50'

function useAccounts() {
  return useQuery({ queryKey: accountsKey, queryFn: () => api.openRouterAccounts(), retry: false, staleTime: 60_000 })
}

export function OpenRouterMeter({ collapsed }: { collapsed: boolean }) {
  const active = useAccounts().data?.active
  const { data, isError } = useQuery({
    queryKey: ['openrouter', 'balance', active], queryFn: () => api.openRouterBalance(),
    enabled: Boolean(active), refetchInterval: 300_000, retry: false,
  })
  if (!active) return null
  const used = data?.remaining == null
  const amount = data?.remaining ?? data?.usage
  const value = isError || amount == null ? '—' : 'US$ ' + amount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: amount > 0 && amount < 0.01 ? 6 : 2 })
  const label = isError ? 'Consulta indisponível' : used ? 'Gasto da chave' : 'Limite restante da chave'
  return <div title={`OpenRouter · ${active} · ${label} · ${value}`} className={`flex items-center gap-1 py-1 tabular-nums ${collapsed ? 'flex-col text-[10px]' : 'text-xs'}`}>
    <span aria-label="OpenRouter">{collapsed ? 'OR' : 'OpenRouter'}</span>
    <span>{used && data && !isError ? 'Gasto ' : ''}{value}</span>
  </div>
}

export function OpenRouterCard({ current }: { current: boolean }) {
  const qc = useQueryClient()
  const accounts = useAccounts()
  const active = accounts.data?.active
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [exploring, setExploring] = useState(false)
  const canSelect = Boolean(active && current)
  const showCatalog = canSelect || exploring
  const models = useQuery({
    queryKey: ['openrouter', 'models'],
    queryFn: () => api.openRouterModels(),
    staleTime: 300_000,
    enabled: showCatalog,
    retry: false,
  })
  const terms = search.trim().toLowerCase().split(/\s+/)
  const results = (models.data?.models ?? []).filter(m => {
    const label = (m.display_name + ' ' + m.model_name).toLowerCase()
    return terms.every(term => label.includes(term))
  })
  async function update(change: OpenRouterChange | string) {
    setBusy(true)
    setMessage('')
    try {
      if (typeof change === 'string') {
        await api.patchConfig('agent.model', change)
        await qc.invalidateQueries({ queryKey: ['kirocrewConfig'] })
        void qc.invalidateQueries({ queryKey: ['resolved-model'] })
        void qc.invalidateQueries({ queryKey: ['available-models'] })
        setMessage(`Modelo padrão salvo para novas sessões do OpenCode · ${change}`)
      } else {
        const next = await api.changeOpenRouter(change)
        qc.setQueryData(accountsKey, next)
        void qc.invalidateQueries({ queryKey: ['openrouter', 'balance'] })
        void qc.invalidateQueries({ queryKey: ['available-models'] })
        setMessage('Contas atualizadas. A mudança vale para novos processos do OpenCode.')
      }
    } catch {
      setMessage(typeof change === 'string' ? 'Falha ao salvar o modelo.' : 'Falha ao atualizar. Confira a chave, o nome da conta e a conexão.')
    } finally {
      setBusy(false)
    }
  }
  return <section className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
    <strong>OpenRouter</strong>
    <p>A chave ativa vale para novos processos do OpenCode. O uso é cobrado pelo OpenRouter.</p>
    {accounts.isError && <p role="alert">Não foi possível consultar as contas.</p>}
    {accounts.data?.accounts.map(name => <div key={name} className="flex items-center gap-2">
      {active === name ? <span>{name} · Ativa</span> : <button type="button" className={button} disabled={busy} onClick={() => void update({ action: 'select', name })}>Usar {name}</button>}
      <button type="button" className={button} disabled={busy} onClick={() => {
        if (window.confirm(`Remover a chave de ${name} do cofre?`)) void update({ action: 'remove', name })
      }}>Remover</button>
    </div>)}
    <form className="flex flex-wrap gap-2" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      event.currentTarget.reset()
      void update({ action: 'add', name: String(data.get('name')), key: String(data.get('key')).trim() })
    }}>
      <input required name="name" pattern="[a-zA-Z0-9_]{1,32}" title="Até 32 letras sem acentos, números ou sublinhados" placeholder="Nome da conta" className={field} />
      <input required name="key" type="password" autoComplete="off" placeholder="Chave do OpenRouter" className={field} />
      <button type="submit" className={button} disabled={busy}>Adicionar e ativar</button>
    </form>
    {active && !current && <p>Ative o OpenCode para escolher um modelo.</p>}
    {!showCatalog && <button type="button" className={button} onClick={() => setExploring(true)}>Explorar modelos</button>}
    {showCatalog && <>
      {!active && <p>Adicione ou ative uma conta para escolher o modelo padrão.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Buscar modelo do OpenRouter" placeholder="Buscar modelo do OpenRouter" value={search} onChange={e => setSearch(e.target.value)} className={field + ' flex-1'} />
        <button type="button" className={button} disabled={models.isFetching} onClick={() => void models.refetch()}>Atualizar modelos</button>
      </div>
      <div role="status" className="text-xs">
        {models.isFetching && <p>Consultando o OpenRouter…</p>}
        {models.isError && !models.data && <p>Não foi possível carregar o catálogo do OpenRouter. Tente atualizar os modelos.</p>}
        {(models.data?.stale || (models.isError && models.data)) && <p>Sem conexão com o catálogo. Exibindo a última lista salva.</p>}
        {models.data && <p>{results.length ? `${results.length} de ${models.data.models.length} modelos com suporte a ferramentas` : 'Nenhum modelo encontrado.'}</p>}
      </div>
      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {results.map(m => <button key={m.model_name} type="button" className={button + ' text-left'} disabled={busy || !canSelect} onClick={() => void update(m.model_name)}>
          <span className="block font-medium">{m.display_name}</span>
          <span className="block break-all text-xs opacity-75">{m.model_name}</span>
        </button>)}
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}
