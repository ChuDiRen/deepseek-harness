/**
 * Wire types shared by the host RPC surface and the browser panel. Values on
 * this contract come from on-disk artifacts the bigbear-toolkit scripts own
 * (chain ledger state, pipeline gate definitions, test-run reports), so every
 * reader must tolerate missing or partially written files.
 */

// ---------------------------------------------------------------- workspaces

export interface WorkbenchWorkspace {
  readonly id: string
  readonly title: string
  readonly path: string
}

// -------------------------------------------------------------------- chains

export type ChainStepStatus = 'pending' | 'running' | 'done' | 'failed'

export interface ChainStepView {
  readonly id: string
  readonly name: string
  /** Gate kinds declared by the pipeline definition, in declaration order. */
  readonly gateTypes: readonly string[]
  readonly status: ChainStepStatus
  readonly artifacts: readonly string[]
  readonly note: string
}

export interface ChainView {
  readonly chain: string
  readonly title: string
  /** False when no `AI-项目状态.<chain>.json` exists yet (pipeline skeleton only). */
  readonly initialized: boolean
  readonly steps: readonly ChainStepView[]
  /** First pending or running step id; `null` when every step is done. */
  readonly currentStepId: string | null
  readonly nextAction: string
  readonly blockers: readonly string[]
}

export interface ChainsSnapshot {
  readonly chains: readonly ChainView[]
}

export interface LedgerCheckResult {
  readonly ok: boolean
  readonly passed: boolean
  readonly message: string
  /** Raw CLI output for diagnosis when parsing fails. */
  readonly output?: string
}

export interface LedgerAdvanceResult {
  readonly ok: boolean
  readonly message: string
  readonly output?: string
}

export interface LedgerNextResult {
  readonly ok: boolean
  readonly message: string
  readonly output?: string
}

// ---------------------------------------------------------------------- runs

export type RunStatus = 'RUNNING' | 'FINISHED' | 'UNKNOWN'

export interface RunEntry {
  /** Absolute run-directory path (`AI-自动化测试报告/<plan>/<时间-运行ID>`). */
  readonly runDir: string
  readonly runLabel: string
  readonly status: RunStatus
  readonly pass: number
  readonly fail: number
  readonly total: number
  readonly finishedAt?: string
  readonly exitCode?: number
  readonly reportHtml?: string
  readonly allureIndex?: string
}

export interface PlanRuns {
  readonly planId: string
  readonly planName?: string
  readonly submit?: {
    readonly pid: number
    readonly log: string
    readonly startedAt: string
  }
  readonly runs: readonly RunEntry[]
  /** Status of the newest run, or `SUBMITTED`-less `null` when never run. */
  readonly latestStatus: RunStatus | null
}

export interface RunsSnapshot {
  readonly plans: readonly PlanRuns[]
}

export interface PlanSummary {
  readonly planId: string
  readonly name: string
}

// ----------------------------------------------------------------------- env

export interface EnvSnapshot {
  readonly venvReady: boolean
  readonly provisioned: boolean
  readonly provisionedAt?: string
  readonly ledgerScript: boolean
  readonly testRunnerReady: boolean
  readonly pythonCmd: string
}

// -------------------------------------------------------------------- report

export interface ReportContent {
  readonly html: string
}
