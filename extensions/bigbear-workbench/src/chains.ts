/**
 * Pure projection of the bigbear chain ledger into workbench views. Reads the
 * pipeline gate definitions (`pipelines/<chain>.json`) and per-chain state
 * files (`<project>/AI-项目状态.<chain>.json`) that bigbear-chain-ledger
 * owns; the ledger CLI remains the single writer, this module only reads.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChainStepStatus, ChainStepView, ChainView, ChainsSnapshot } from './types.ts'

interface PipelineGateDef {
  readonly type?: unknown
}

interface PipelineStepDef {
  readonly id?: unknown
  readonly name?: unknown
  readonly gates?: unknown
}

interface PipelineDef {
  readonly chain?: unknown
  readonly title?: unknown
  readonly steps?: unknown
}

interface LedgerStepState {
  readonly id?: unknown
  readonly status?: unknown
  readonly artifacts?: unknown
  readonly note?: unknown
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    // A torn or foreign file must not take the whole snapshot down.
    return undefined
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function readPipelineDefs(pipelinesDir: string): Map<string, { title: string; steps: readonly { id: string; name: string; gateTypes: readonly string[] }[] }> {
  const defs = new Map<string, { title: string; steps: readonly { id: string; name: string; gateTypes: readonly string[] }[] }>()
  if (!existsSync(pipelinesDir)) return defs
  for (const file of readdirSync(pipelinesDir)) {
    if (!file.endsWith('.json')) continue
    const raw = readJson(join(pipelinesDir, file)) as PipelineDef | undefined
    if (typeof raw !== 'object' || raw === null || typeof raw.chain !== 'string' || !Array.isArray(raw.steps)) continue
    const steps = raw.steps.flatMap((step: PipelineStepDef) => {
      if (typeof step !== 'object' || step === null || typeof step.id !== 'string') return []
      const gates = Array.isArray(step.gates) ? step.gates : []
      const gateTypes = gates
        .map((gate: PipelineGateDef) => typeof gate === 'object' && gate !== null && typeof gate.type === 'string' ? gate.type : '')
        .filter(type => type !== '')
      return [{ id: step.id, name: asString(step.name, step.id), gateTypes }]
    })
    defs.set(raw.chain, { title: asString(raw.title, raw.chain), steps })
  }
  return defs
}

function readLedgerState(projectDir: string, chain: string): Map<string, { status: ChainStepStatus; artifacts: readonly string[]; note: string }> {
  const states = new Map<string, { status: ChainStepStatus; artifacts: readonly string[]; note: string }>()
  const raw = readJson(join(projectDir, `AI-项目状态.${chain}.json`)) as { steps?: unknown } | undefined
  if (typeof raw !== 'object' || raw === null || !Array.isArray(raw.steps)) return states
  for (const step of raw.steps as LedgerStepState[]) {
    if (typeof step !== 'object' || step === null || typeof step.id !== 'string') continue
    const status = step.status === 'running' || step.status === 'done' || step.status === 'failed'
      ? step.status
      : 'pending'
    const artifacts = Array.isArray(step.artifacts)
      ? step.artifacts.filter((artifact): artifact is string => typeof artifact === 'string')
      : []
    states.set(step.id, { status, artifacts, note: asString(step.note) })
  }
  return states
}

/**
 * Merge pipeline gate definitions with ledger state into per-chain views.
 * Uninitialized chains render the pipeline skeleton with every step pending.
 * @param projectDir - workspace root holding the `AI-项目状态.*.json` files.
 * @param pipelinesDir - toolkit pipeline definition directory.
 * @returns the snapshot payload for the `chains.snapshot` RPC endpoint.
 */
export function projectChainsSnapshot(projectDir: string, pipelinesDir: string): ChainsSnapshot {
  const defs = readPipelineDefs(pipelinesDir)
  const chains: ChainView[] = []
  for (const [chain, def] of defs) {
    const state = readLedgerState(projectDir, chain)
    const initialized = state.size > 0
    const steps: ChainStepView[] = def.steps.map((step) => {
      const ledger = state.get(step.id)
      return {
        id: step.id,
        name: step.name,
        gateTypes: step.gateTypes,
        status: ledger?.status ?? 'pending',
        artifacts: ledger?.artifacts ?? [],
        note: ledger?.note ?? '',
      }
    })
    // 与 ledger.py 的 _first_pending 同语义：failed 是待修复的第一顺位待办，
    // 否则工作台的当前步骤与账本 next 指向分叉。
    const current = steps.find(step => step.status !== 'done')
    const failed = steps.filter(step => step.status === 'failed')
    chains.push({
      chain,
      title: def.title,
      initialized,
      steps,
      currentStepId: current?.id ?? null,
      nextAction: current === undefined
        ? '无（全部步骤完成）'
        : `推进 ${current.id}（${current.name}）`,
      blockers: failed.map(step => `${step.id}: ${step.note}`.trim()),
    })
  }
  return { chains }
}
