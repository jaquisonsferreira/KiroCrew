import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { api } from '../api/client'
import { offlinePollMs, useFlowUpdates } from './useFlowUpdates'

const flowList = {
  queryKey: ['event-flows', 'list'] as const,
  queryFn: () => api.eventFlows({ op: 'list' }),
  staleTime: offlinePollMs,
}

export function useFlowList() {
  const client = useQueryClient()
  const { data, isError } = useQuery(flowList)
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: flowList.queryKey }), [client])
  const sync = useCallback(
    (initial: boolean) => initial ? client.prefetchQuery(flowList) : refresh(),
    [client, refresh],
  )
  useFlowUpdates(sync)
  return { data, isError, refresh }
}
