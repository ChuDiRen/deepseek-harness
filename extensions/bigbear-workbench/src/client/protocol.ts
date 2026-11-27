/** Wire helpers for the workbench browser panel. */

/** One browser RPC caller (the injected `ctx.connection.rpc`). */
export interface ClientRpc {
  call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>
}

export type {
  ChainStepStatus,
  ChainStepView,
  ChainView,
  ChainsSnapshot,
  EnvSnapshot,
  LedgerAdvanceResult,
  LedgerCheckResult,
  LedgerNextResult,
  PlanRuns,
  PlanSummary,
  ReportContent,
  RunEntry,
  RunStatus,
  RunsSnapshot,
  WorkbenchWorkspace,
} from '../types.ts'

/** One browser roster row for a background job (jobs view projection). */
export interface JobRow {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: string
  readonly progress?: string
  readonly detail?: string
}

/** One rpc.call response envelope from the host adapters. */
export interface RpcResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly code: string; readonly message: string; readonly details: object }
}

/** Unwrap a host RPC envelope; throws the server message on failure. */
export function unwrapRpcResult<T>(response: unknown): T {
  const envelope = response as RpcResult<T> | undefined
  if (typeof envelope !== 'object' || envelope === null || typeof envelope.ok !== 'boolean') {
    throw new Error('The workbench host returned an invalid response envelope.')
  }
  if (!envelope.ok) throw new Error(envelope.error?.message ?? 'The workbench request failed.')
  return envelope.value as T
}
