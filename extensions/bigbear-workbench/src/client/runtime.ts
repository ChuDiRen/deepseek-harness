/**
 * Browser-side state for the workbench panel. One session-scoped observable
 * aggregates the `/bigbear-workbench` endpoints (chains, runs, plans, env,
 * workspaces) and a second observable proxies the `/dsh-automation` channel
 * for the scheduled-automations section, so the panel adds no host transport
 * of its own for that part.
 */

import { unwrapRpcResult } from './protocol.ts'
import type {
  ChainsSnapshot,
  ClientRpc,
  EnvSnapshot,
  PlanSummary,
  RunsSnapshot,
  WorkbenchWorkspace,
} from './protocol.ts'


export const WORKBENCH_CHANNEL = '/bigbear-workbench'
export const AUTOMATION_CHANNEL = '/dsh-automation'

// ---------------------------------------------------------------- workbench

export interface WorkbenchSnapshot {
  readonly workspaces: readonly WorkbenchWorkspace[]
  readonly projectDir: string | null
  readonly chains: ChainsSnapshot
  readonly plans: readonly PlanSummary[]
  readonly runs: RunsSnapshot
  readonly env: EnvSnapshot | null
}

export interface WorkbenchClientState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly snapshot?: WorkbenchSnapshot
  readonly error?: string
  /** Wall-clock ms of the last successful snapshot assembly; drives the freshness stamp. */
  readonly updatedAt?: number
}

export interface WorkbenchStateSource {
  getSnapshot(): WorkbenchClientState
  subscribe(listener: () => void): () => void
}

export interface WorkbenchRuntime {
  readonly source: WorkbenchStateSource
  refresh(): Promise<void>
  selectWorkspace(path: string): Promise<void>
  checkChain(projectDir: string, chain: string, step: string): Promise<string>
  advanceChain(projectDir: string, chain: string, step: string, status: 'done' | 'failed', note?: string): Promise<string>
  submitRun(projectDir: string, planId: string): Promise<void>
  bootstrapEnv(projectDir: string): Promise<void>
  readReport(projectDir: string, path: string): Promise<{ html: string }>
}

/** One session-scoped observable; the framework binds it into useWorkbenchState. */
export function createWorkbenchRuntime(rpc: ClientRpc): WorkbenchRuntime {
  let state: WorkbenchClientState = { phase: 'idle' }
  const listeners = new Set<() => void>()
  let refreshPromise: Promise<void> | undefined
  let refreshToken = 0
  const publish = (next: WorkbenchClientState): void => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  const source: WorkbenchStateSource = {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const call = async <T>(endpoint: string, payload: unknown): Promise<T> =>
    unwrapRpcResult<T>(await rpc.call(WORKBENCH_CHANNEL, endpoint, payload))

  const refresh = (): Promise<void> => {
    // A superseded in-flight refresh (workspace switch, manual re-poll) must
    // not publish stale data: the token invalidates its result, and only the
    // still-current promise releases the shared handle.
    const token = ++refreshToken
    const previous = state.snapshot
    publish(previous === undefined ? { phase: 'loading' } : { phase: 'loading', snapshot: previous })
    const promise = (async () => {
      try {
        // Resolve (or keep) the active workspace first: every other read anchors on it.
        let projectDir = previous?.projectDir ?? null
        const listed = await call<{ workspaces: readonly WorkbenchWorkspace[] }>('workspaces', {})
        if (token !== refreshToken) return
        if (projectDir === null || !listed.workspaces.some(workspace => workspace.path === projectDir)) {
          projectDir = listed.workspaces[0]?.path ?? null
        }
        const [chains, plans, runs, env] = projectDir === null
          ? [{ chains: [] }, [], { plans: [] }, null] as const
          : await Promise.all([
            call<ChainsSnapshot>('chains.snapshot', { projectDir }),
            call<{ plans: readonly PlanSummary[] }>('plans.list', { projectDir }),
            call<RunsSnapshot>('runs.snapshot', { projectDir }),
            call<EnvSnapshot>('env.snapshot', { projectDir }),
          ])
        if (token !== refreshToken) return
        publish({
          phase: 'ready',
          updatedAt: Date.now(),
          snapshot: {
            workspaces: listed.workspaces,
            projectDir,
            chains: chains as ChainsSnapshot,
            plans: (plans as { plans: readonly PlanSummary[] }).plans,
            runs: runs as RunsSnapshot,
            env: env as EnvSnapshot | null,
          },
        })
      } catch (error) {
        if (token !== refreshToken) return
        const message = error instanceof Error ? error.message : String(error)
        publish(previous === undefined
          ? { phase: 'error', error: message }
          : { phase: 'error', snapshot: previous, error: message })
        throw error
      }
    })()
    refreshPromise = promise
    void promise.catch(() => undefined).finally(() => {
      if (refreshPromise === promise && token === refreshToken) refreshPromise = undefined
    })
    return promise
  }

  const mutateThenRefresh = async (endpoint: string, payload: unknown): Promise<void> => {
    await call(endpoint, payload)
    await refresh().catch(() => undefined)
  }

  return {
    source,
    refresh,
    async selectWorkspace(path) {
      const previous = state.snapshot
      publish({
        phase: 'ready',
        snapshot: {
          workspaces: previous?.workspaces ?? [],
          projectDir: path,
          chains: previous?.chains ?? { chains: [] },
          plans: previous?.plans ?? [],
          runs: previous?.runs ?? { plans: [] },
          env: previous?.env ?? null,
        },
      })
      await refresh().catch(() => undefined)
    },
    async checkChain(projectDir, chain, step) {
      const result = await call<{ passed: boolean; message: string }>('chains.check', { projectDir, chain, step })
      return `${result.passed ? '✓' : '✗'} ${result.message}`
    },
    async advanceChain(projectDir, chain, step, status, note) {
      const result = await call<{ ok: boolean; message: string }>('chains.advance',
        note === undefined ? { projectDir, chain, step, status } : { projectDir, chain, step, status, note })
      await refresh().catch(() => undefined)
      return `${result.ok ? '✓' : '✗'} ${result.message}`
    },
    async submitRun(projectDir, planId) {
      await mutateThenRefresh('runs.submit', { projectDir, planId })
    },
    async bootstrapEnv(projectDir) {
      await mutateThenRefresh('env.bootstrap', { projectDir })
    },
    async readReport(projectDir, path) {
      // The panel shows the returned document in an in-panel overlay frame:
      // top-level blob:/window.open navigation is unreliable behind popup
      // blockers and embedded-browser hosts.
      return await call<{ html: string }>('report.read', { projectDir, path })
    },
  }
}

// --------------------------------------------------------------- automations

export interface AutomationDefinition {
  readonly id: string
  readonly revision: number
  readonly name: string
  readonly status: string
  readonly scheduleSummary: string
  readonly timeZone?: string
  readonly nextRunAt?: string
  readonly lastRunAt?: string
  readonly lastRunStatus?: string
}

export interface AutomationRun {
  readonly id: string
  readonly automationId: string
  readonly automationName: string
  readonly status: string
  readonly scheduledFor?: string
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly summary?: string
  readonly error?: string
}

export interface AutomationSnapshot {
  readonly workspaceName: string
  readonly automations: readonly AutomationDefinition[]
  readonly runs: readonly AutomationRun[]
  readonly serverNow: string
}

export interface AutomationClientState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  readonly snapshot?: AutomationSnapshot
  readonly error?: string
}

export interface AutomationStateSource {
  getSnapshot(): AutomationClientState
  subscribe(listener: () => void): () => void
}

export interface AutomationRuntime {
  readonly source: AutomationStateSource
  refresh(): Promise<void>
  mutateAutomation(automationId: string, mutation: 'pause' | 'resume'): Promise<void>
  runNow(automationId: string): Promise<void>
}

/**
 * Thin proxy over the dsh-automation loopback channel: the panel renders the
 * schedule list and lifecycle buttons, while the full Automations tab stays
 * the authority for authoring.
 */
export function createAutomationProxy(rpc: ClientRpc, sessionId: string): AutomationRuntime {
  let state: AutomationClientState = { phase: 'idle' }
  const listeners = new Set<() => void>()
  const publish = (next: AutomationClientState): void => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  const source: AutomationStateSource = {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const call = async <T>(endpoint: string, payload: unknown): Promise<T> =>
    unwrapRpcResult<T>(await rpc.call(AUTOMATION_CHANNEL, endpoint, payload))
  const refresh = async (): Promise<void> => {
    // The snapshot endpoint validates a live session id; the global panel has
    // none, so it degrades to the session-hint state without a request.
    if (sessionId === '') {
      publish({ phase: 'unavailable' })
      return
    }
    publish(state.snapshot === undefined ? { phase: 'loading' } : { phase: 'loading', snapshot: state.snapshot })
    try {
      const value = await call<AutomationSnapshot>('snapshot', { sessionId })
      publish({
        phase: 'ready',
        snapshot: {
          workspaceName: value.workspaceName,
          serverNow: value.serverNow,
          automations: value.automations.map(definition => ({
            id: definition.id,
            revision: definition.revision,
            name: definition.name,
            status: definition.status,
            scheduleSummary: definition.scheduleSummary,
            ...(definition.timeZone === undefined ? {} : { timeZone: definition.timeZone }),
            ...(definition.nextRunAt === undefined ? {} : { nextRunAt: definition.nextRunAt }),
            ...(definition.lastRunAt === undefined ? {} : { lastRunAt: definition.lastRunAt }),
            ...(definition.lastRunStatus === undefined ? {} : { lastRunStatus: definition.lastRunStatus }),
          })),
          runs: value.runs.slice(0, 20).map(run => ({
            id: run.id,
            automationId: run.automationId,
            automationName: run.automationName,
            status: run.status,
            ...(run.scheduledFor === undefined ? {} : { scheduledFor: run.scheduledFor }),
            ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
            ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
            ...(run.summary === undefined ? {} : { summary: run.summary }),
            ...(run.error === undefined ? {} : { error: run.error }),
          })),
        },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // The channel 404/405s whenever the dsh-automation plugin is absent or
      // failed to activate; the schedule section degrades to read-only hint.
      const unavailable = /requires a live source session|loopback|HTTP 40[45]/.test(message)
      publish(state.snapshot === undefined
        ? { phase: unavailable ? 'unavailable' : 'error', error: message }
        : { phase: unavailable ? 'unavailable' : 'error', snapshot: state.snapshot, error: message })
    }
  }
  const mutateThenRefresh = async (endpoint: string, payload: unknown): Promise<void> => {
    await call(endpoint, payload)
    await refresh().catch(() => undefined)
  }
  return {
    source,
    refresh,
    async mutateAutomation(automationId, mutation) {
      await mutateThenRefresh('mutate', { sessionId, automationId, mutation })
    },
    async runNow(automationId) {
      await mutateThenRefresh('run-now', { sessionId, automationId })
    },
  }
}
