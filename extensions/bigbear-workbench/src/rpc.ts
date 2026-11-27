/**
 * Loopback-only host RPC adapter for the workbench web panel. The channel
 * triggers toolkit writes (ledger advance, test submission, bootstrap), so it
 * is registered with the same loopback fence dsh-automation uses for
 * unattended-write control surfaces.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { projectChainsSnapshot } from './chains.ts'
import { envSnapshot } from './env.ts'
import { pythonCommand, resolveSkillDir, testRunnerCommand, toolkitPaths } from './paths.ts'
import { projectRunsSnapshot, listPlans } from './runs.ts'
import { launchDetached, runCommand } from './spawn.ts'
import type { LedgerAdvanceResult, LedgerCheckResult, LedgerNextResult, WorkbenchWorkspace } from './types.ts'

export interface WorkbenchRpcDeps {
  readonly skillDir: string
  readonly listWorkspaces: () => readonly WorkbenchWorkspace[]
}

interface RpcContext {
  readonly connection: {
    readonly rpc: {
      handle(
        channel: string,
        handler: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>,
        options: { readonly authority: 'loopback' | 'trusted-host' },
      ): () => Promise<void>
    }
  }
  inject(
    services: readonly string[],
    apply: (scoped: RpcContext) => void,
  ): void
}

const LEDGER_TIMEOUT_MS = 60_000

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} must be a non-empty string`)
  return value
}

/** A workspace root that exists on disk; every endpoint anchors on it. */
function projectDir(value: unknown): string {
  const dir = resolve(string(value, 'projectDir'))
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`projectDir does not exist or is not a directory: ${dir}`)
  }
  return dir
}

function errorResult(error: unknown): { readonly ok: false; readonly error: Record<string, unknown> } {
  const message = error instanceof Error ? error.message : String(error)
  const badRequest = /must|does not exist|not found|outside/.test(message)
  return {
    ok: false,
    error: { code: badRequest ? 'bad-request' : 'internal', message, details: {} },
  }
}

function parseLedgerJson(stdout: string): Record<string, unknown> | undefined {
  const start = stdout.indexOf('{')
  if (start < 0) return undefined
  try {
    const parsed: unknown = JSON.parse(stdout.slice(start))
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** The panel may only open reports inside the workspace's report directory. */
function reportInsideProject(project: string, path: string): string {
  const resolved = resolve(path)
  const reportRoot = resolve(join(project, 'AI-自动化测试报告'))
  if (!resolved.startsWith(reportRoot + sep) || !resolved.endsWith('.html') || !existsSync(resolved)) {
    throw new Error('report path must be an existing .html file under the workspace report directory')
  }
  return resolved
}

/**
 * Register the `/bigbear-workbench` channel.
 * @param ctx - host context (uses the connection/webServer pair for the loopback fence).
 * @param deps - resolved toolkit paths plus the workspace lister.
 * @returns the channel disposer.
 */
export function registerWorkbenchRpc(ctx: RpcContext, deps: WorkbenchRpcDeps): () => Promise<void> {
  const paths = toolkitPaths(deps.skillDir)
  let disposeRpc: (() => Promise<void>) | undefined
  ctx.inject(['connection', 'webServer'], (webCtx) => {
    disposeRpc = webCtx.connection.rpc.handle('/bigbear-workbench', async (endpoint, rawPayload, signal) => {
      try {
        if (signal.aborted) throw new Error('The request was cancelled.')
        const payload = record(rawPayload, 'payload')
        switch (endpoint) {
          case 'workspaces':
            return { ok: true, value: { workspaces: deps.listWorkspaces() } }
          case 'chains.snapshot': {
            const project = projectDir(payload.projectDir)
            return { ok: true, value: projectChainsSnapshot(project, paths.pipelinesDir) }
          }
          case 'chains.next': {
            const project = projectDir(payload.projectDir)
            const args = ['--project-dir', project]
            if (payload.chain !== undefined) args.push('--chain', string(payload.chain, 'chain'))
            const outcome = await runCommand(pythonCommand(project), [paths.ledgerScript, 'next', ...args], project, LEDGER_TIMEOUT_MS)
            const value: LedgerNextResult = {
              ok: outcome.code === 0,
              message: outcome.code === 0 ? outcome.stdout.trim() : outcome.stderr.trim() || outcome.stdout.trim(),
            }
            return { ok: true, value }
          }
          case 'chains.check': {
            const project = projectDir(payload.projectDir)
            const chain = string(payload.chain, 'chain')
            const step = string(payload.step, 'step')
            const outcome = await runCommand(
              pythonCommand(project),
              [paths.ledgerScript, 'check', '--project-dir', project, '--chain', chain, '--step', step, '--json'],
              project,
              LEDGER_TIMEOUT_MS,
            )
            const parsed = parseLedgerJson(outcome.stdout)
            const problems = Array.isArray(parsed?.problems) ? (parsed?.problems as unknown[]).map(String) : []
            const evidence = Array.isArray(parsed?.evidence) ? (parsed?.evidence as unknown[]).map(String) : []
            const passed = parsed?.ok === true
            const value: LedgerCheckResult = {
              ok: outcome.code !== -1 && !outcome.timedOut,
              passed,
              message: passed
                ? evidence.join('\n') || '门禁通过'
                : problems.join('\n') || outcome.stderr.trim() || outcome.stdout.trim(),
              ...(outcome.timedOut || outcome.code === -1 ? { output: outcome.stderr || outcome.stdout } : {}),
            }
            return { ok: true, value }
          }
          case 'chains.advance': {
            const project = projectDir(payload.projectDir)
            const chain = string(payload.chain, 'chain')
            const step = string(payload.step, 'step')
            const status = string(payload.status, 'status')
            if (status !== 'done' && status !== 'failed') {
              throw new Error('status must be done or failed')
            }
            const args = [
              paths.ledgerScript, 'advance',
              '--project-dir', project,
              '--chain', chain,
              '--step', step,
              '--status', status,
            ]
            if (payload.note !== undefined) args.push('--note', string(payload.note, 'note'))
            if (payload.force === true) args.push('--force')
            const outcome = await runCommand(pythonCommand(project), args, project, LEDGER_TIMEOUT_MS)
            const value: LedgerAdvanceResult = {
              ok: outcome.code === 0,
              message: outcome.code === 0 ? outcome.stdout.trim() : outcome.stderr.trim() || outcome.stdout.trim(),
            }
            return { ok: true, value }
          }
          case 'plans.list': {
            const project = projectDir(payload.projectDir)
            return { ok: true, value: { plans: listPlans(project) } }
          }
          case 'runs.snapshot': {
            const project = projectDir(payload.projectDir)
            return { ok: true, value: projectRunsSnapshot(project) }
          }
          case 'runs.submit': {
            const project = projectDir(payload.projectDir)
            const planId = string(payload.planId, 'planId')
            const runner = testRunnerCommand(project)
            const pid = launchDetached(runner.cmd, [
              ...runner.args,
              '--project-dir', project,
              '--plan-id', planId,
              '--submit',
            ], project)
            if (pid < 0) throw new Error('failed to launch bigbear-test-runner')
            return { ok: true, value: { pid } }
          }
          case 'env.snapshot': {
            const project = projectDir(payload.projectDir)
            return { ok: true, value: envSnapshot(project, paths) }
          }
          case 'env.bootstrap': {
            const project = projectDir(payload.projectDir)
            const pid = launchDetached(pythonCommand(project), [paths.provisionScript, '--project-dir', project], project)
            if (pid < 0) throw new Error('failed to launch provision.py')
            return { ok: true, value: { started: true, pid } }
          }
          case 'report.read': {
            const project = projectDir(payload.projectDir)
            const path = reportInsideProject(project, string(payload.path, 'path'))
            return { ok: true, value: { html: readFileSync(path, 'utf-8') } }
          }
          default:
            throw new Error(`unknown workbench endpoint '${endpoint}'`)
        }
      } catch (error) {
        return errorResult(error)
      }
    }, { authority: 'loopback' })
  })
  return async () => { await disposeRpc?.() }
}
