/**
 * Configuration endpoints: the kiro agent config, the default agent, the
 * kirocrew config read/save/patch, the ACP backend probes behind
 * `agent.acp_backend`, and the dashboard settings blob.
 */

import type { ClientTransport } from './transport'

export type OpenRouterCatalog = {
  stale: boolean
  models: { model_name: string; display_name: string; context: number; output: number; reasoning: boolean }[]
}
export type OpenRouterAccounts = { accounts: string[]; active: string }
export type OpenRouterChange = { action: 'add'; name: string; key: string } | { action: 'select' | 'remove'; name: string }

export type SketchKind = 'note' | 'text' | 'sticker' | 'rectangle' | 'circle' | 'ellipse' | 'diamond' | 'triangle' | 'inverted' | 'star' | 'pen' | 'marker' | 'arrow' | 'line'
export type SketchColor = 'lemon' | 'peach' | 'rose' | 'violet' | 'sky' | 'mint' | 'ink'
export type SketchItem = {
  id: string
  kind: SketchKind
  color: SketchColor
  x: number
  y: number
  width: number
  height: number
  text: string
  points: [number,number][]
  comments: string[]
}
export type EventCanvas = { locked?: string[]; layers?: string[]; items?: SketchItem[]; positions: { x: number; y: number }[]; parents: number[] }
export type RoutePolicy = { profile: 'economy' | 'balanced' | 'quality' | 'subscriptions' | 'emergency' | 'custom'; accounts?: string[]; balances?: boolean }
export type FlowBudget = { dailyCents: number; monthlyCents: number; reserveCents: number }
export type FlowMetrics = {
  account?: string
  model?: string
  tier?: string
  backend?: string
  profile?: string
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  costUsd?: number
  costSource?: 'catalog' | 'provider'
  credits?: number
  firstVisibleMs?: number
}
export type FlowOffer = { mode: 'read' | 'draft'; fingerprint: string }
export type FlowStep = {
  slot?: string
  source?: string
  project?: string
  automatic?: FlowOffer
  mode?: 'browser' | 'computer'
  check?: string
  review?: 'owner' | 'smart'
  inputs?: number[]
  retries?: number
  flow?: string
  revision?: string
  key?: string
  choices?: string[]
  threshold?: number
  onError?: 'branch'
  kind?: 'kas' | 'desktop' | 'decision' | 'transform' | 'remember' | 'recall' | 'each' | 'join' | 'subflow' | 'bot' | 'wait' | 'approval' | 'condition' | 'composio'
  bot?: string
  prompt?: string
  branch?: string
  seconds?: number
  path?: string
  value?: string
  app?: string
  account?: string
  tool?: string
  arguments?: string
}
export type FlowAccount = { id: string; bot: string; alias: string; app: string; tools: string[] }
export type FlowRun = {
  id: number
  flow: string
  revision: string
  created: number
  status: string
  ref: string
  result: string
  step: number
  nodes?: Record<string, { status: string; branch?: string; session?: string; detail?: string; wake?: number; reason?: string; slot?: string; workflowId?: string; nativeStatus?: string; uncertain?: boolean; evidence?: { screens: number; actions: number; held: boolean; last: string }; authorization?: 'read' | 'draft' | 'owner'; choices?: string[]; selected?: string; suggestion?: string; score?: number; origin?: string }>
}
export type EventFlow = {
  routing?: RoutePolicy
  botRoutes?: Record<string, RoutePolicy>
  budget?: FlowBudget
  canvas?: EventCanvas
  id?: string
  revision?: string
  name: string
  installation?: string
  minutes?: number
  wakeBot?: string
  wakeCaller?: string
  source: 'wake' | 'schedule' | 'githubApp' | 'github' | 'webhook' | 'manual' | 'poll' | 'sketch' | 'composio'
  triggerAccount?: string
  event: string
  repos: string[]
  labels: string[]
  branch: string
  humans: boolean
  ready: boolean
  active: boolean
  path: string
  equals: string
  steps: FlowStep[]
}
export type FlowSchema = {
  type?: string
  title?: string
  description?: string
  default?: unknown
  enum?: (string | number | boolean)[]
  required?: string[]
  properties?: Record<string, FlowSchema>
  items?: FlowSchema
  anyOf?: FlowSchema[]
}
export type FlowBotReport = {
  busy: boolean
  queued: number
  current?: string
  next: number | null
  flows: string[]
  attempts: number
  tokens: number
  credits: number
  costUsd?: number
  estimated?: number
  unknown?: number
  activity: { run: number; node: number; flow: string; started: number; finished: number | null; status: string; metrics: FlowMetrics }[]
}
export type FlowExamples = Record<number, { answer?: string; choice?: string; failure?: boolean }>
export type FlowTrace = {
  node: number
  status: 'computed' | 'mocked' | 'pending' | 'skipped' | 'error' | 'blocked'
  detail?: string
  output?: string
  review?: boolean
  reason?: string
  branch?: string
  profile?: RoutePolicy['profile']
  truncated?: boolean
}

export type FlowTotals = {
  attempts: number
  completed: number
  failed: number
  running: number
  interrupted: number
  degraded: number
  quota: number
  tokens: number
  cached: number
  credits: number
  reported: number
  estimated: number
  reportedUsd: number
  estimatedUsd: number
  unknown: number
  medianFirstMs: number | null
  p95FirstMs: number | null
  visible: number
  durationMs: number
}
export type FlowOutcomes = { completed: number; active: number; failed: number; rejected: number }
export type FlowAnalysis = {
  since: number
  until: number
  totals: FlowTotals
  runs: FlowOutcomes
  series: { start: number; end: number; metrics: FlowTotals }[]
  budgets: { flow: string; dailyUsd: number; monthlyUsd: number; reserveUsd: number; dayUsd: number; monthUsd: number }[]
  bots: { id: string; metrics: FlowTotals }[]
  flows: { id: string; metrics: FlowTotals; runs: FlowOutcomes }[]
  accounts: { id: string; account: string; backend: string; model: string; metrics: FlowTotals }[]
}

export type EventFlowResponse = {
  eventShape?: Record<string, unknown> | null
  analytics?: FlowAnalysis
  trace?: FlowTrace[]
  sampleAccount?: boolean
  simulation?: { turns: number; seconds: number; approvals: number; unresolved: number }
  callers?: { id: string; name: string }[]
  chats?: { slot: string; title: string; project: string }[]
  recipes?: { source: string; name: string; inputs: string[] }[]
  note?: string
  operations?: { attention: number[]; queued?: number; bots: Record<string, FlowBotReport> }
  offer?: FlowOffer | null
  schema?: FlowSchema
  triggers?: {slug: string; name: string; schema: FlowSchema}[]
  subscribed?: boolean
  versions?: {flow: EventFlow; created: number}[]
  backend?: string
  routes?: {id: string; name: string; model: string; reasoning: boolean; context: number; inputUsd: number | null; outputUsd: number | null}[]
  sessions?: {metrics?: FlowMetrics; session: string; started: number; status: string; prompt: string; answer: string; truncated: boolean}[]
  inspection?: Record<string,{input?: string;output?:string}>
  install?: string
  url?: string
  repositories?: string[]
  more?: boolean
  answer?: string
  bots: Record<string, string>
  flows: EventFlow[]
  errors: Record<string, string>
  runs: FlowRun[]
  accounts?: FlowAccount[]
  enabled: boolean
  flow?: EventFlow
  secret?: string
  status?: string
}
export type DesktopSettings = { context: string; cpus: number; memory: number; idle: number; auto: boolean }
export type DesktopStatus = {
  settings?: DesktopSettings | null
  paused?: boolean
  running: boolean
  contexts: Record<string, 'local' | 'remote'>
  context?: string
  manual: boolean
}

export type DesktopInput =
  | { op: 'click' | 'right' | 'double'; x: number; y: number }
  | { op: 'key'; key: string }
  | { op: 'type'; text: string }
  | { op: 'terminal' | 'files' | 'browser' | 'up' | 'down' }

export type BotPolicy = {
  history: 'off' | 'own' | 'all'
  live: 'off' | 'read'
  peers: string[] | null
  workspaces: string[] | null
  owner: 'off' | 'ask'
  workers: 'off' | 'read' | 'manage'
  create: boolean
  schedules: 'off' | 'read' | 'manage'
}

export type BotAccess = {
  bot: string
  policy: BotPolicy
  revision: string
  bots: Record<string, string>
  workspaces: string[]
  approval: string
}

export type ComposioListing = { app: string; name: string; description?: string; logo?: string; noAuth?: boolean; customOAuth?: boolean }
export type AccessMode = 'off' | 'read' | 'write' | 'full' | 'custom'
export type AppPermission = {mode: AccessMode | 'keep'; default: boolean; tools?: string[]}
export type ComposioTool = { slug: string; name: string; readOnly: boolean; level?: AccessMode }
export type ComposioAccount = {
  id: string
  alias: string
  profiles?: Record<string, AccessMode>
  defaults: string[]
  grants: Record<string, string>
  selected?: Record<string, string[]>
  status: 'pending' | 'active' | 'inactive' | 'missing' | 'unavailable'
}
export type ComposioStatus = {
  configured: boolean
  targets: Record<string, string>
  apps: (ComposioListing & {
    accounts?: ComposioAccount[]
    selected?: Record<string, string[]>
    tools: string[]
    status: 'off' | 'pending' | 'active' | 'inactive' | 'missing' | 'unavailable'
    grants: Record<string, string>
  })[]
}

export type ComposioChange = { account?: string } & (
  | { action: 'access'; app: string; alias?: string; permissions: Record<string, AppPermission> }
  | { action: 'default'; app: string; target: string; enabled: boolean }
  | { action: 'rename'; app: string; alias: string }
  | { action: 'select'; app: string; target: string; tool: string; enabled: boolean }
  | { action: 'connect'; app: string; alias?: string }
  | { action: 'disconnect'; app: string }
  | { action: 'grant'; app: string; target: string; mode: 'read' | 'write' | 'off' }
)


/**
 * Whether THIS MACHINE has an ACP backend's components installed.
 *
 * `'unknown'` means the check itself failed, and it is NOT a synonym for
 * `'missing'`: telling someone to install what they may already have costs them a
 * global package install for nothing. Consumers must keep the three apart.
 */
export type AcpBackendInstalled = 'installed' | 'missing' | 'unknown'

/**
 * Why a Strands provider's Test connection failed (`POST /api/strands-providers/test`).
 * A code, not text, so the card words the remedy in the reader's language.
 */
export type StrandsProviderTestCode =
  | 'unknown_entry'
  | 'no_key'
  | 'header_unusable'
  | 'url_refused'
  | 'redirect'
  | 'auth'
  | 'model_not_found'
  | 'field_rejected'
  | 'no_tool_call'
  | 'timeout'
  | 'unreachable'
  | 'vendor_error'

/** The Strands project's Python environment (`GET /api/strands-python-env`). */
export interface StrandsPythonEnvStatus {
  /** The environment's path on the gateway host. */
  venv: string
  /** Why a session cannot run on it, `''` when it can. */
  issue: string
  /** Each pinned package: the pin and the releases installed, empty when absent. */
  packages: { name: string; pinned: string; installed: string[] }[]
  /** A pinned package is installed at another release than its pin. */
  behind: boolean
  installing: boolean
  /** Why the last install failed, `''` when it did not. */
  error: string
  /** The known cause of that failure (`no_release`, `unreachable`, `timeout`), `''` otherwise. */
  error_code: string
}

/** The answer of a Test connection. `code` is set when `ok` is false. */
export interface StrandsProviderTestResult {
  ok: boolean
  code?: StrandsProviderTestCode
  /** The vendor's HTTP status, when it answered. */
  status?: number
  /** For `field_rejected`: the request field the vendor refused. */
  field?: string
}

/**
 * What a Crew bot with no pin of its own runs on (`GET /api/acp-backends`
 * `crewmate_harness`), in the config spelling, and which setting decided it:
 * `legacy` is a stored `agent.member_acp_backend`, `settings` is
 * `agent.acp_backend`, and `fallback` is KAS because Crew bots cannot run on
 * `settings_harness`.
 */
export interface CrewmateHarnessReadout {
  harness: string
  source: 'legacy' | 'settings' | 'fallback'
  settings_harness: string
  /** Bots with no pin that their own settings keep on KAS, by name. Absent from an older gateway. */
  kept_on_kas?: string[]
  /** Whether the Bots on KAS cannot start for want of Kiro Crew's sign-in, as the gateway decides it: the stored one lapsed, or their route has none; false when unknown. Absent from an older gateway. */
  bots_need_sign_in?: boolean
}

/**
 * One row of `GET /api/acp-backends` — a backend the code knows about, paired
 * with what this build can serve and what this machine actually has.
 *
 * `selectable` is a BUILD/edition-and-policy fact (the same set
 * `PATCH /api/config/kirocrew` validates against); `installed` is a machine fact.
 * They are independent: a build can serve a backend whose binary is absent, and a
 * machine can hold a backend this build refuses to run.
 *
 * `missing_components` is non-empty only when `installed === 'missing'`;
 * `install_command` is `''` when there is nothing to suggest.
 */
export interface AcpBackendProbe {
  id: string
  policy_id: string
  selectable: boolean
  /** Explicit gateway capability: this harness can complete setup without Kiro CLI. */
  independent_setup: boolean
  installed: AcpBackendInstalled
  missing_components: string[]
  install_command: string
  /**
   * Install steps as text, set only on a `'missing'` row that no one command
   * installs (Google Antigravity's archive download). Shown as text, never in the
   * copy block. OPTIONAL: a gateway that predates it sends none.
   */
  install_instructions?: string
  /**
   * Set only on a `'missing'` row whose binary DOES resolve but runs a release
   * other than the one the gateway verified (GitHub Copilot CLI's pin): the
   * release it found. The row then reads "Wrong version" rather than "Not
   * installed", and `install_command` installs the verified release. OPTIONAL
   * because a gateway that predates this field sends none.
   */
  found_version?: string
  /**
   * Installed on disk, but the RUNNING gateway already resolved its absence and
   * cached that for the process's life — so a session started now would still
   * fail. Disables the option and says restart, rather than offering a control
   * that is guaranteed to error.
   */
  restart_required: boolean
  /**
   * Set when every session start refuses this harness on this host: it is
   * enforced and its credential mask cannot apply here. `'host'` = the host has
   * no OS sandbox backend; `'setting'` = `agent.sandbox` leaves the one it has
   * off; `'platform'` = native Windows, which runs only the harnesses its
   * harness mask covers. OPTIONAL: a gateway that predates it sends none.
   */
  sandbox_refusal?: '' | 'host' | 'setting' | 'platform'
  /**
   * How this harness gets its credential, and what to tell an operator who has
   * not given it one. OPTIONAL because a gateway that predates this field sends
   * no `auth` at all, and the panel already treats absent probe information as
   * "say nothing, gate nothing".
   *
   * `sign_in_remedy` is a complete sentence rendered VERBATIM: the server owns
   * the wording, so it carries no placeholder to interpolate and is not
   * translated here. `signs_in_separately` is what decides whether the sentence
   * is shown at all -- a harness authenticating through Crew's own identity
   * store has no separate sign-in to finish.
   */
  auth?: {
    sign_in_remedy: string
    signs_in_separately: boolean
  }
  /**
   * The capability card: what this harness can do, projected on the server from
   * the capability memberships it already declared
   * (`agent_sdk/backend_cards.py`). OPTIONAL, like `auth`, because a gateway
   * that predates it sends none and the panel says nothing about what it was
   * not told.
   *
   * A LIST and not a map, so the SERVER owns the order: a new line appears in
   * the right place with no edit here. `id` is a stable machine key and the
   * LABEL is this frontend's, which is what makes the labels translatable at
   * all -- a label is written once per capability and every harness reuses it.
   * An id with no label here is SKIPPED rather than rendered raw, the opposite
   * of the `policy_id` fallback for a name: a bare `private_memory_mcp` in
   * front of a reader is worse than one line fewer, while a chip with no text
   * at all is worse than a policy id.
   *
   * `available` is a BOOL on every line, including an unmeasured one, where it is
   * false: a reader that ignores `measured` gets the fail-closed not-available
   * answer and never a promise. `measured` is absent from a gateway that predates
   * the third state, which is why the panel tests it for `=== false` rather than for
   * falsiness -- absent means measured, the two-level answer that gateway is sending.
   * `unmeasured_reason` is a machine CODE (`no_driven_capture`), labelled in the
   * panel like every other id on the card, and is `''` on a measured line.
   */
  capabilities?: {
    id: string
    available: boolean
    measured?: boolean
    unmeasured_reason?: string
  }[]
  /**
   * The card's DETAIL lines: same entry shape as `capabilities`, real differences
   * outside the curated core. The panel folds them behind a disclosure and keeps
   * them out of the "supports N of M" count. OPTIONAL: an older gateway sends none.
   */
  details?: {
    id: string
    available: boolean
    measured?: boolean
    unmeasured_reason?: string
  }[]
  /**
   * Ids of the SECURITY notes that hold for this harness: which layer confines
   * the agent, whether Crew hands its own credential to the child, how an
   * unclassifiable approval is answered.
   *
   * A separate list from `operator_notes` because the panel renders them in two
   * places. These go OUTSIDE every disclosure, beside `tool_approval`: "Crew's
   * sandbox is not confining this child" is as material as how the harness is
   * made to ask, and a fact behind a closed disclosure is one an operator
   * comparing harnesses does not see. The split is the SERVER's, so this frontend
   * cannot promote or bury a note by accident.
   */
  security_notes?: string[]
  /**
   * Ids of the where-it-lives notes that hold: whose disk holds the transcript,
   * which side supplies the model list, which channel carries a command. Ids
   * only, because a note is either raised or absent -- "this harness does not
   * relocate its home on a pod" is not a line anyone reads.
   */
  operator_notes?: string[]
  /**
   * How this harness is made to ask before it runs a tool: the core's own
   * `Routing` value, as the string. The one GRADED line on the card, and the
   * reason the card is otherwise two-level -- a membership set carries one bit,
   * while this enum already names five mechanisms and one "not established".
   */
  tool_approval?: string
  /**
   * Whether the BUILD offers this harness as a choice, before deployment policy
   * narrows anything. False means known-but-never-offered, which is a different
   * state from policy-denied and is the one the panel shows rather than hides:
   * a policy denial is not the reader's to fix, and a build exclusion is a
   * standing fact the tool-approval line explains.
   */
  offered_by_build?: boolean
  /**
   * What switching to this harness COSTS the reader, from the mirror declarations
   * `providers/mirrors/registry.py` already carries (`agent_sdk/backend_mcp_ability.py`).
   * OPTIONAL, like every other card field, because a gateway that predates it sends
   * none.
   *
   * A user-consequence subset rather than a projection dump: a line is here only where
   * switching costs a feature, adds a risk, or makes one of the reader's own agent-file
   * settings ineffective. Which ROUTE Crew takes to the harness -- native, mirror,
   * external -- is deliberately absent: it is true, and it costs the reader nothing.
   * `kirocrew doctor` states it for the reader diagnosing a route.
   *
   * `per_tool_deny` is `PerToolDeny`'s value (`settings-file` / `per-call` /
   * `whole-server`), `''` where the declaration carries none, and
   * `costs_whole_server` is the server's own classification of it: `true` where
   * switching ONE tool off can cost a whole server rather than that tool, which is
   * `whole-server` and `per-call` alike. The panel renders the rule only where that
   * flag holds, and the `per-call` exception under it.
   *
   * `ineffective` lists the spec settings that will not take effect here, as one list
   * however the core ruled them -- a withhold is a settled decision, a no-channel an
   * open gap, and both answer the reader's one question the same way. Stated only where
   * they hold, so a harness that honours the whole file renders nothing.
   *
   * It is ADVISORY. Per-tool MCP deny is not a requirement on every provider: a harness
   * with no per-call deny channel withholds the whole server instead, and this is where
   * it says so before a session runs. Nothing here refuses a selection.
   */
  mcp?: {
    per_tool_deny: string
    costs_whole_server?: boolean
    /** Servers that keep per-tool deny where the reach costs others whole. */
    spared_servers?: string[]
    ineffective: string[]
  }
}

/** `GET /api/optimizer/instructions`: the two parts of Optimize prompt's system
 *  prompt and the length cap on `agent.optimizer_instructions`, which replaces
 *  `default_instructions`. */
export interface OptimizerInstructions {
  framing: string
  default_instructions: string
  max_chars: number
}

export type AccountBackend = 'claude' | 'codex' | 'kiro' | 'kas'

export interface AccountWindow {
  usedPercent: number
  minutes: number
  resetsAt: number | null
}

export interface AccountReading {
  primary: boolean
  label: string | null
  selected: boolean
  windows: AccountWindow[]
}
export type AccountLoginRequest =
  | { action: 'start'; id: string }
  | { action: 'status' | 'cancel'; id: string; loginId: string }
  | { action: 'submit'; id: string; loginId: string; code: string }
export interface AccountLoginResult {
  loginId: string
  state: 'starting' | 'waiting' | 'submitted' | 'verifying' | 'connected' | 'cancelled' | 'expired' | 'failed'
  url?: string
  deviceCode?: string
}
export type ProfileChange =
  | { action: 'add'; label: string }
  | { action: 'pause' | 'enable' | 'up' | 'down' | 'first' | 'remove'; id: string }
export type ProviderAccount = { id: string; provider: string; name: string; url: string; model: string; enabled: boolean; legacy: string }
export type ProviderList = { accounts: ProviderAccount[]; presets: Record<string, string>; names: Record<string, string> }
export type ProviderDraft = Omit<ProviderAccount, 'enabled'> & { key: string }
export type ProviderChange = ({ action: 'add' | 'edit' } & ProviderDraft) | { action: 'first' | 'down' | 'up' | 'remove' | 'pause' | 'enable'; id: string }
export interface ProfileList {
  order?: string[]
  primaryConnected?: boolean | null
  accounts: { id: string; label: string; enabled: boolean; command: string | null }[]
  overridden: boolean
  limit: number
}

export function createConfigEndpoints({ post, put, j, jfetch: fetch }: ClientTransport) {
  const settings = {
    // Agent config
    agentConfig: () => fetch('/api/agent/config').then(j),
    saveAgentConfig: (config: object) => put('/api/agent/config', { config }).then(j),
    // One readout for both defaults: `default_agent` is the default crewmate,
    // `default_template` the template a session runs when nothing names one
    // (the effective name, a deleted template's fallback included).
    // `overridden` says config.local.json pins the template, so a template
    // write is refused; `override_path` names that file (owner only).
    defaultAgent: () => fetch('/api/config/default-agent').then(j) as Promise<{ default_agent: string; default_template: string; overridden: boolean; override_path?: string }>,
    /** The default for NEW SESSIONS is a template (`agent.default_agent`); a
     *  crewmate alias sets the roster's default crewmate instead. `agent_kind`
     *  names which the caller means when a template and a crewmate share a name. */
    setDefaultAgent: (agent: string, agent_kind?: 'member' | 'template') =>
      put('/api/config/default-agent', { agent, ...(agent_kind ? { agent_kind } : {}) }).then(j),
    /** Pin which file a contested agent name runs (`agent.spec_pins`). Owner-only. */
    setAgentSpecPin: (agent: string, file: string) =>
      put('/api/agent-spec-pins/' + encodeURIComponent(agent), { file }).then(j) as Promise<{ ok: boolean; agent: string; file: string }>,
    kirocrewConfig: () => fetch('/api/config/kirocrew').then(j),
    saveKirocrewConfig: (agent: object) => put('/api/config/kirocrew', { agent }).then(j) as Promise<{ ok?: boolean; restart_required?: boolean; error?: string }>,
    /** Owner-only. */
    optimizerInstructions: () => fetch('/api/optimizer/instructions').then(j) as Promise<OptimizerInstructions>,
    /** `unset` removes the stored value so the default applies (Settings -> Advanced keys only). */
    patchConfig: (path: string, value: unknown, opts?: { ifUnset?: boolean; unset?: boolean }) => fetch('/api/config/kirocrew', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, value, ...(opts?.ifUnset ? { if_unset: true } : {}), ...(opts?.unset ? { unset: true } : {}) }) }).then(j),
    // Owner-only, and absent (404) on an older gateway. Both of those reach the
    // caller as a rejection, which is the intended signal: "no probe information",
    // to be treated as fail-open rather than as a verdict.
    // `kiro_selection_runs_on_kas`: `agent.acp_backend` is stored as Kiro CLI and
    // sessions run it on KAS, so the Agent Harness panel offers to save KAS.
    // `kiro_cli_runs_on_kas`: a Kiro CLI pick would run on KAS here, whatever is saved.
    accountLogin: (backend: AccountBackend, request: AccountLoginRequest) =>
      post(`/api/acp-backends/${backend}/accounts`, request).then(j) as Promise<AccountLoginResult>,
    accountLimits: (backend: AccountBackend, slot: string, refresh: boolean) => {
      const params = new URLSearchParams({ slot })
      if (refresh) params.set('refresh', '1')
      return fetch(`/api/acp-backends/${backend}/accounts/limits?${params}`).then(j) as Promise<{ accounts: AccountReading[] }>
    },
    eventFlows: (body: Record<string, unknown>) =>
      post('/api/event-flows', body).then(j) as Promise<EventFlowResponse>,
    botComputer: (name: string, action: ({ op: 'configure' } & DesktopSettings) | { op: 'start'; context: string } | { op: 'status' | 'stop' | 'take' | 'release' | 'pause' | 'resume' }) =>
      post('/api/bot-computer', { name, ...action }).then(j) as Promise<DesktopStatus>,
    botScreen: (name: string) =>
      post('/api/bot-computer', { name, op: 'screen' }).then(j) as Promise<{ image: string }>,
    botInput: (name: string, action: DesktopInput) =>
      post('/api/bot-computer', { name, ...action }).then(j) as Promise<{ ok: boolean }>,
    botPermissions: (name: string) =>
      fetch(`/api/bot-permissions?${new URLSearchParams({ name })}`).then(j) as Promise<BotAccess>,
    saveBotPermissions: (bot: string, policy: BotPolicy, revision: string) =>
      post('/api/bot-permissions', { bot, policy, revision }).then(j) as Promise<Omit<BotAccess, 'approval'>>,
    openCodeBalance: (slot: string) => fetch('/api/openrouter?view=provider-balance&slot=' + encodeURIComponent(slot)).then(j) as Promise<{ name?: string; provider?: string; currency?: string; remaining?: number | null; usage?: number | null }>,
    openCodeProviders: () => fetch('/api/openrouter?view=providers').then(j) as Promise<ProviderList>,
    changeOpenCodeProvider: (change: ProviderChange) => post('/api/openrouter?view=providers', change).then(j) as Promise<ProviderList>,
    discoverOpenCodeModels: (draft: ProviderDraft) => post('/api/openrouter?view=providers', { ...draft, action: 'discover' }).then(j) as Promise<{ models: string[] }>,
    openRouterModels: () => fetch('/api/openrouter?view=models').then(j) as Promise<OpenRouterCatalog>,
    openRouterAccounts: () => fetch('/api/openrouter').then(j) as Promise<OpenRouterAccounts>,
    openRouterBalance: () => fetch('/api/openrouter?view=balance').then(j) as Promise<{ limit: number | null; remaining: number | null; usage: number }>,
    changeOpenRouter: (change: OpenRouterChange) => fetch('/api/openrouter', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
    }).then(j) as Promise<OpenRouterAccounts>,
    composioCatalog: () => fetch('/api/composio?view=catalog').then(j) as Promise<{ apps: ComposioListing[] }>,
    composioTools: (app: string, search: string, cursor: string) =>
      fetch(`/api/composio?${new URLSearchParams({view: 'tools', app, search, cursor})}`).then(j) as Promise<{ tools: ComposioTool[]; cursor: string }>,
    composioAccess: (app: string) => fetch(`/api/composio?${new URLSearchParams({view:'access',app})}`).then(j) as Promise<{tools: ComposioTool[]}>,
    composioStatus: () => fetch('/api/composio').then(j) as Promise<ComposioStatus>,
    composioChange: (change: ComposioChange) =>
      post('/api/composio', change).then(j) as Promise<{ url?: string; account?: string }>,
    accountProfiles: (backend: AccountBackend) =>
      fetch(`/api/acp-backends/${backend}/accounts`).then(j) as Promise<ProfileList>,
    updateAccountProfile: (backend: AccountBackend, change: ProfileChange) =>
      post(`/api/acp-backends/${backend}/accounts`, change).then(j) as Promise<ProfileList>,
    acpBackends: () =>
      fetch('/api/acp-backends').then(j) as Promise<{
        backends: AcpBackendProbe[]
        kiro_selection_runs_on_kas?: boolean
        kiro_cli_runs_on_kas?: boolean
        crewmate_harness?: CrewmateHarnessReadout
      }>,
    // Re-take ONE backend's verdict with this gateway's cached absence dropped first,
    // and answer with that backend's row in the shape `acpBackends` sends -- so the
    // caller splices it into the list it already holds rather than keeping a second
    // notion of a row. A POST, because it mutates spawn-path state; the GET above can
    // only report the divergence, which is what `restart_required` says.
    botModelCatalog: (backend: string, slot: string, catalog: 'check' | 'refresh') =>
      post('/api/acp-backends/recheck', { backend, slot, catalog }).then(j) as Promise<{
        account: string | null
        primary: boolean
        models: { model_name: string; display_name?: string }[]
      }>,
    acpBackendRecheck: (backend: string) => post('/api/acp-backends/recheck', { backend }).then(j) as Promise<{ backend: AcpBackendProbe }>,
    // Owner-only. One small tool-call request on the saved entry's own wire and
    // model; the answer names a status and a reason code, never the vendor's body.
    strandsProviderTest: (id: string) =>
      post('/api/strands-providers/test', { id }).then(j) as Promise<StrandsProviderTestResult>,
    // Owner-only. The Strands project's Python environment, and the background job
    // that creates it and installs the pinned packages, from one https index if named.
    strandsPythonEnv: () =>
      fetch('/api/strands-python-env').then(j) as Promise<StrandsPythonEnvStatus>,
    strandsPythonEnvInstall: (indexUrl: string) =>
      post('/api/strands-python-env/install', indexUrl ? { index_url: indexUrl } : {}).then(j) as Promise<StrandsPythonEnvStatus>,
  }

  const dashboardRead = {
    // Dashboard config
    dashboardConfig: () => fetch('/api/dashboard/config').then(j),
  }

  const dashboardWrite = {
    updateDashboardConfig: (body: object) => put('/api/dashboard/config', body).then(j),
  }

  return { settings, dashboardRead, dashboardWrite }
}
