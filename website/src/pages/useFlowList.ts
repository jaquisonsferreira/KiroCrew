import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { api } from '../api/client'
import { useFlowUpdates } from './useFlowUpdates'

const flowListKey = ['event-flows', 'list'] as const

export function useFlowList() {
  const client = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: flowListKey,
    queryFn: () => api.eventFlows({ op: 'list' }),
    staleTime: 60000,
  })
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: flowListKey }), [client])
  useFlowUpdates(refresh)
  return { data, isError, refresh }
}
