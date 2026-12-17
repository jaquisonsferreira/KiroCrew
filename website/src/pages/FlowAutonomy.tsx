import { useTranslation } from 'react-i18next'
import type { FlowOffer } from '../api/client/config'
import { Btn, Toggle } from '../components/ui'

export function AutonomyField({ value, offer, onChange }: {
  value?: FlowOffer
  offer?: FlowOffer | null
  onChange: (next?: FlowOffer) => void
}) {
  const { t } = useTranslation()
  const current = value && value.mode === offer?.mode && value.fingerprint === offer.fingerprint
  if (value && !current) {
    return (
      <div className="grid gap-2">
        <p className="text-warn-text">{t('flowOps.changed')}</p>
        <Btn onClick={() => onChange(undefined)}>{t('flowOps.require')}</Btn>
      </div>
    )
  }
  if (!offer) return <span className="text-sm text-muted">{t('flows.actionHelp')}</span>
  const label = t(offer.mode === 'read' ? 'flowOps.autoRead' : 'flowOps.autoDraft')
  return (
    <div className="rounded-xl border border-border p-3 grid gap-2">
      <div className="flex justify-between gap-2 items-center">
        <strong>{label}</strong>
        <Toggle label={label} checked={!!current} onChange={(on) => onChange(on ? offer : undefined)} />
      </div>
      <p className="text-sm text-muted">{t(current ? 'flowOps.autoScope' : 'flows.actionHelp')}</p>
    </div>
  )
}
