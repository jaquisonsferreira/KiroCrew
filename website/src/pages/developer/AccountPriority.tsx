import { ArrowDown, ArrowUp, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Btn } from '../../components/ui'

export function AccountPriority({ index, count, enabled, primary, busy, move }: {
  index: number
  count: number
  enabled: boolean
  primary: boolean
  busy: boolean
  move: (action: 'first' | 'up' | 'down') => void
}) {
  const { t } = useTranslation()
  return <>
    {enabled && !primary && <Btn type="button" disabled={busy} title={t('providerQueue.first')} aria-label={t('providerQueue.first')} onClick={() => move('first')}><Star size={14} /></Btn>}
    {index > 0 && <Btn type="button" disabled={busy} title={t('backupAccounts.up')} aria-label={t('backupAccounts.up')} onClick={() => move('up')}><ArrowUp size={14} /></Btn>}
    {index < count - 1 && <Btn type="button" disabled={busy} title={t('providerQueue.down')} aria-label={t('providerQueue.down')} onClick={() => move('down')}><ArrowDown size={14} /></Btn>}
  </>
}
