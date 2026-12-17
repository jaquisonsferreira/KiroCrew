import type { EventFlow, FlowAccount, FlowStep } from '../api/client/config'

export type StepKind = NonNullable<FlowStep['kind']>

export function composioStep(bot: string, account?: FlowAccount): FlowStep {
  return {
    kind: 'composio',
    automatic: undefined,
    bot: account?.bot || bot,
    app: account?.app,
    account: account?.id,
    tool: account?.tools[0],
    arguments: '{}',
  }
}

type StepContext = {
  bot: string
  account?: FlowAccount
  parent?: FlowStep
  extra: number[]
  child?: EventFlow
  prompt?: string
  eventPath?: string
}

export function createStep(
  kind: StepKind,
  { bot, account, parent, extra, child, prompt = '', eventPath = 'event.title' }: StepContext,
  t: (key: string) => string,
): FlowStep {
  switch (kind) {
    case 'bot':
      return { bot, prompt }
    case 'kas':
      return { kind, slot: '', project: '', source: '', arguments: '{}' }
    case 'desktop':
      return { kind, bot, prompt, mode: 'browser', check: '', review: 'owner' }
    case 'decision':
      return { kind, path: parent ? 'previous' : eventPath, choices: [t('flows.yes'), t('flows.no')], threshold: 80, prompt: prompt || t('flowOps.validatePrompt') }
    case 'transform':
      return { kind, arguments: JSON.stringify(eventPath ? { value: '{{' + eventPath + '}}' } : {}) }
    case 'remember':
      return { kind, key: 'last', path: parent ? 'previous' : eventPath }
    case 'recall':
      return { kind, key: 'last' }
    case 'condition':
      return { kind, path: 'event.action', value: 'opened' }
    case 'wait':
      return { kind, seconds: 60 }
    case 'approval':
      return { kind, prompt }
    case 'composio':
      return composioStep(bot, account)
    case 'each':
      return { kind, bot, path: 'event.items', prompt }
    case 'join':
      return { kind, inputs: extra.slice(0, 1) }
    case 'subflow':
      return { kind, flow: child?.id, revision: child?.revision }
  }
}
