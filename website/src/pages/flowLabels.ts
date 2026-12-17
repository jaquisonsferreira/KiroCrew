import type { FlowBudget, RoutePolicy, SketchColor, SketchKind } from '../api/client/config'

const eventKeys = new Map([
  ['github', 'flows.github'],
  ['poll', 'flows.poll'],
  ['webhook', 'flows.webhook'],
  ['manual', 'flows.manual'],
  ['composio', 'flows.composio'],
  ['githubApp', 'flows.githubApp'],
  ['schedule', 'flows.schedule'],
  ['sketch', 'flows.sketch'],
  ['wake', 'flowOps.wake'],
  ['pr.opened', 'flows.pr_opened'],
  ['pr.merged', 'flows.pr_merged'],
  ['pr.updated', 'flows.pr_updated'],
  ['pr.reviewRequested', 'flows.pr_reviewRequested'],
  ['pr.ready', 'flows.pr_ready'],
  ['pr.closed', 'flows.pr_closed'],
  ['issue.opened', 'flows.issue_opened'],
  ['issue.closed', 'flows.issue_closed'],
  ['issue.labeled', 'flows.issue_labeled'],
  ['comment', 'flows.comment'],
  ['ci.failed', 'flows.ci_failed'],
  ['saved', 'flows.saved'],
  ['matched', 'flows.matched'],
  ['reviewProposal', 'flows.reviewProposal'],
  ['invalidJson', 'flows.invalidJson'],
  ['error', 'flows.error'],
  ['active', 'flows.active'],
  ['paused', 'flows.paused'],
  ['ping', 'flows.ping'],
  ['repository', 'flows.repository'],
  ['event', 'flows.event'],
  ['bot', 'flows.bot'],
  ['draft', 'flows.draft'],
  ['label', 'flows.label'],
  ['branch', 'flowOps.differentBranch'],
  ['duplicate', 'flowOps.duplicateEvent'],
  ['condition', 'flows.condition'],
  ['cycle', 'flows.cycle'],
  ['invalid', 'flows.invalid'],
  ['queued', 'flows.queued'],
  ['running', 'flows.running'],
  ['completed', 'flows.completed'],
  ['failed', 'flows.failed'],
  ['changed', 'flows.changed'],
  ['interrupted', 'flows.interrupted'],
  ['degraded', 'flowOps.partial'],
  ['retry', 'flowOps.retrying'],
  ['approval', 'flows.approval'],
  ['approved', 'flows.approved'],
  ['rejected', 'flows.rejected'],
  ['waiting', 'flows.waiting'],
  ['skipped', 'flows.skipped'],
])

const simulationKeys = new Map([
  ['computed', 'flowOps.sim_computed'],
  ['mocked', 'flowOps.sim_mocked'],
  ['pending', 'flowOps.sim_pending'],
  ['blocked', 'flowOps.sim_blocked'],
  ['skipped', 'flowOps.sim_skipped'],
  ['error', 'flowOps.sim_error'],
])

const reasonKeys = new Map([
  ['wake_review', 'flowOps.wake_review'],
  ['wake_lost', 'flowOps.wake_lost'],
  ['desktop_held', 'flowOps.desktop_held'],
  ['desktop_denied', 'flowOps.desktop_denied'],
  ['desktop_start', 'flowOps.desktop_start'],
  ['desktop_review', 'flowOps.desktop_review'],
  ['kas_launch', 'flowOps.kas_launch'],
  ['kas_off', 'flowOps.kas_off'],
  ['kas_chat', 'flowOps.kas_chat'],
  ['kas_recipe', 'flowOps.kas_recipe'],
  ['kas_wait', 'flowOps.kas_wait'],
  ['kas_check', 'flowOps.kas_check'],
  ['kas_unknown', 'flowOps.kas_unknown'],
  ['kas_refused', 'flowOps.kas_refused'],
  ['kas_failed', 'flowOps.kas_failed'],
])

export function flowLabelKey(key: string): string {
  return eventKeys.get(key) ?? 'flowOps.unknownStatus'
}

export function simulationLabelKey(status: string): string {
  return simulationKeys.get(status) ?? 'flowOps.unknownStatus'
}

export function reasonLabelKey(reason: string): string {
  return reasonKeys.get(reason) ?? 'flowOps.unknownStatus'
}

export const profileKeys = {
  economy: 'flowOps.economy',
  balanced: 'flowOps.balanced',
  quality: 'flowOps.quality',
  subscriptions: 'flowOps.subscriptions',
  emergency: 'flowOps.emergency',
  custom: 'flowOps.custom',
} as const satisfies Record<RoutePolicy['profile'], string>

export const budgetKeys = {
  dailyCents: 'flowOps.dailyCents',
  monthlyCents: 'flowOps.monthlyCents',
  reserveCents: 'flowOps.reserveCents',
} as const satisfies Record<keyof FlowBudget, string>

export const sketchKeys = {
  note: 'flows.note',
  text: 'flows.text',
  sticker: 'flows.sticker',
  shapes: 'flows.shapes',
  circle: 'flows.circle',
  rectangle: 'flows.rectangle',
  ellipse: 'flows.ellipse',
  triangle: 'flows.triangle',
  inverted: 'flows.inverted',
  diamond: 'flows.diamond',
  star: 'flows.star',
  pen: 'flows.pen',
  line: 'flows.line',
  marker: 'flows.marker',
  select: 'flows.select',
  erase: 'flows.erase',
  arrow: 'flows.arrow',
  colors: 'flows.colors',
  lemon: 'flows.lemon',
  peach: 'flows.peach',
  rose: 'flows.rose',
  violet: 'flows.violet',
  sky: 'flows.sky',
  mint: 'flows.mint',
  ink: 'flows.ink',
  duplicate: 'flows.duplicate',
  remove: 'flows.remove',
  closePanel: 'flows.closePanel',
  removeComment: 'flows.removeComment',
} as const satisfies Record<SketchKind | SketchColor, string> & Record<string, string>
