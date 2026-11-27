/** Injected DSH client service shapes the workbench panel consumes. */

import type { ComponentType } from 'react'
import type { AutomationClientState, AutomationRuntime, WorkbenchClientState, WorkbenchRuntime } from './runtime.js'
import type { WorkbenchLocaleKey } from './locales.js'
import type { ClientRpc, JobRow } from './protocol.js'

export type { ClientRpc, JobRow } from './protocol.js'

export type Translate = (key: WorkbenchLocaleKey, params?: Record<string, unknown>) => string

export interface JobsClient {
  /** Roster snapshot source keyed by session id. */
  readonly state: {
    getSnapshot(): { readonly rows: Readonly<Record<string, readonly JobRow[]>> }
    subscribe(listener: () => void): () => void
  }
  watchRows(sessionId: string): () => void
  kill(sessionId: string, id: string): Promise<{ readonly ok: boolean }>
}

export interface WorkbenchViewProps {
  readonly sessionId: string
  readonly t: Translate
  readonly useWorkbenchState: {
    <Selected>(selector: (value: WorkbenchClientState) => Selected): Selected
  }
  readonly useAutomationState: {
    <Selected>(selector: (value: AutomationClientState) => Selected): Selected
  }
  readonly refresh: WorkbenchRuntime['refresh']
  readonly selectWorkspace: WorkbenchRuntime['selectWorkspace']
  readonly checkChain: WorkbenchRuntime['checkChain']
  readonly advanceChain: WorkbenchRuntime['advanceChain']
  readonly submitRun: WorkbenchRuntime['submitRun']
  readonly bootstrapEnv: WorkbenchRuntime['bootstrapEnv']
  readonly readReport: WorkbenchRuntime['readReport']
  readonly mutateAutomation: AutomationRuntime['mutateAutomation']
  readonly runNow: AutomationRuntime['runNow']
  readonly refreshAutomations: AutomationRuntime['refresh']
  readonly jobs: JobsClient
}

export interface ClientContext {
  effect(factory: () => void | (() => void), label?: string): void
  connection: {
    readonly rpc: ClientRpc
  }
  sessions: {
    refresh(): Promise<void>
    open(sessionId: string): void
  }
  jobs: JobsClient
  locale: {
    register(
      namespace: string,
      dictionaries: { readonly zh: Record<string, string>; readonly en: Record<string, string> },
    ): () => void
    bind(namespace: string): Translate
  }
  slots: {
    /** Register into one slot key; the register factory runs per reconciliation pass. */
    inject(
      name: 'conversation.view' | 'main' | 'sidebar.panellist',
      register: () => void | (() => void),
    ): void
    register(
      options: {
        readonly name: 'conversation.view' | 'main' | 'sidebar.panellist'
        /** Keyed-seat key: the `main` global panel id. */
        readonly key?: string
        /** List-seat id: the `conversation.view` tab id, or the `sidebar.panellist` panel id. */
        readonly id?: string
        readonly order?: number
        readonly locale?: string
        readonly label?: () => string
        /** Session-scoped inject factory; the session-less `main` panel receives `''`. */
        readonly inject?: (sessionId: string) => {
          readonly sessionId?: string
          readonly hooks?: Record<string, unknown>
          readonly refresh?: WorkbenchRuntime['refresh']
          readonly selectWorkspace?: WorkbenchRuntime['selectWorkspace']
          readonly checkChain?: WorkbenchRuntime['checkChain']
          readonly advanceChain?: WorkbenchRuntime['advanceChain']
          readonly submitRun?: WorkbenchRuntime['submitRun']
          readonly bootstrapEnv?: WorkbenchRuntime['bootstrapEnv']
          readonly readReport?: WorkbenchRuntime['readReport']
          readonly mutateAutomation?: AutomationRuntime['mutateAutomation']
          readonly runNow?: AutomationRuntime['runNow']
          readonly refreshAutomations?: AutomationRuntime['refresh']
          readonly jobs?: JobsClient
        }
      },
      component: ComponentType<WorkbenchViewProps>,
    ): () => void
  }
}
