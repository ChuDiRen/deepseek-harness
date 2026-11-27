/**
 * dsh-bigbear-workbench — host half of the bigbear automation workbench.
 * Registers one loopback RPC surface (`/bigbear-workbench`) that aggregates
 * the bigbear-toolkit automation state: chain-ledger pipelines, test-run
 * batches, workspace environment health, and the report reader. The web panel
 * (see `./client`) renders it; scheduled automations and background jobs are
 * consumed client-side through their own channels and services.
 */

import z from '@deepseek-ai/schemastery'
import { resolveSkillDir } from './paths.ts'
import { registerWorkbenchRpc } from './rpc.ts'
import type { WorkbenchWorkspace } from './types.ts'

export const name = 'bigbear-workbench'

/**
 * Required host services: the workspace lister plus the connection/webServer
 * pair the loopback RPC registration rides on.
 */
export const inject = ['workspaceRegistry', 'connection', 'webServer']

export interface Config {
  /** Toolkit root override; defaults to the sibling `extensions/bigbear-toolkit`. */
  readonly toolkitDir?: string
}

export const Config = z.object({
  toolkitDir: z.string(),
})

/** Minimal structural view of the host services this plugin touches. */
interface HostContext {
  /** Register an effect-scoped disposal on the plugin's fiber. */
  effect(dispose: () => unknown, name: string): Promise<void> | void
  workspaceRegistry: {
    list(): ReadonlyArray<{ readonly id: unknown; readonly title: string; readonly path: string }>
  }
}

/** Mount the workbench RPC surface. A missing toolkit fails activation loudly. */
export async function apply(ctx: HostContext, rawConfig: Config): Promise<void> {
  const skillDir = resolveSkillDir(rawConfig.toolkitDir)
  await ctx.effect(() => {
    const listWorkspaces = (): readonly WorkbenchWorkspace[] =>
      ctx.workspaceRegistry.list().map(workspace => ({
        id: String(workspace.id),
        title: String(workspace.title),
        path: String(workspace.path),
      }))
    return registerWorkbenchRpc(ctx as never, { skillDir, listWorkspaces })
  }, 'dsh-bigbear-workbench: rpc surface')
}
