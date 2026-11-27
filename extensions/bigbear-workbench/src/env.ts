/**
 * Read-only health projection of a workspace's bigbear provisioning state:
 * the `.venv-bigbear` interpreter, the provision manifest, and the toolkit
 * script reachability the panel's actions depend on.
 */

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pythonCommand, testRunnerCommand, type ToolkitPaths } from './paths.ts'
import type { EnvSnapshot } from './types.ts'

function provisionedAt(venvDir: string): string | undefined {
  const manifest = join(venvDir, '.bigbear-provisioned.json')
  if (!existsSync(manifest)) return undefined
  try {
    return statSync(manifest).mtime.toISOString()
  } catch {
    return undefined
  }
}

/**
 * Project the workspace environment health for the `env.snapshot` endpoint.
 * @param projectDir - workspace root owning `.venv-bigbear`.
 * @param paths - toolkit script paths from {@link toolkitPaths}.
 * @param platform - process platform for the layout probe (tests inject win32).
 * @returns the readiness snapshot.
 */
export function envSnapshot(
  projectDir: string,
  paths: ToolkitPaths,
  platform: NodeJS.Platform = process.platform,
): EnvSnapshot {
  const venvDir = join(projectDir, '.venv-bigbear')
  const venvReady = existsSync(venvDir) && statSync(venvDir).isDirectory()
  return {
    venvReady,
    provisioned: existsSync(join(venvDir, '.bigbear-provisioned.json')),
    ...(venvReady ? { provisionedAt: provisionedAt(venvDir) } : {}),
    ledgerScript: existsSync(paths.ledgerScript),
    testRunnerReady: testRunnerCommand(projectDir, platform).args.length === 0,
    pythonCmd: pythonCommand(projectDir, platform),
  }
}
