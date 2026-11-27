/**
 * Toolkit and workspace layout resolution for the workbench host surface.
 * Mirrors dsh-bigbear-agents' toolkit discovery (row config → env override →
 * sibling `extensions/bigbear-toolkit` → legacy standalone location) and the
 * toolkit's own `.venv-bigbear` interpreter convention.
 */

import { existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const LEGACY_TOOLKIT_DIR = 'E:/Full-link-load-testing/bigbear-toolkit'

/** Absolute paths into the bigbear-toolkit skill library the workbench drives. */
export interface ToolkitPaths {
  /** `.../bigbear-toolkit/.claude/skills` — the SKILL.md library root. */
  readonly skillDir: string
  readonly ledgerScript: string
  readonly pipelinesDir: string
  readonly provisionScript: string
}

/**
 * Locate the bigbear-toolkit SKILL.md library.
 * @param configToolkitDir - toolkit root from the row config.
 * @param env - process environment override for tests.
 * @returns absolute skill directory path.
 * @throws when no candidate exists — a missing toolkit fails activation loudly.
 */
export function resolveSkillDir(
  configToolkitDir: string | undefined = undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates: string[] = []
  if (configToolkitDir !== undefined && configToolkitDir.trim() !== '') {
    candidates.push(resolve(configToolkitDir.trim()))
  }
  const fromEnv = env.BIGBEAR_TOOLKIT_DIR
  if (fromEnv !== undefined && fromEnv.trim() !== '') {
    candidates.push(resolve(fromEnv.trim()))
  }
  candidates.push(
    fileURLToPath(new URL('../../bigbear-toolkit/.claude/skills/', import.meta.url)),
    join(LEGACY_TOOLKIT_DIR, '.claude', 'skills'),
  )
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate
  }
  throw new Error(`bigbear-workbench: bigbear-toolkit skills directory not found (tried: ${candidates.join(', ')})`)
}

/**
 * Pin the toolkit script locations for a resolved skill directory.
 * @param skillDir - absolute `.claude/skills` path from {@link resolveSkillDir}.
 * @returns the ledger, pipeline, and bootstrap script paths.
 */
export function toolkitPaths(skillDir: string): ToolkitPaths {
  return {
    skillDir,
    ledgerScript: join(skillDir, 'bigbear-chain-ledger', 'scripts', 'ledger.py'),
    pipelinesDir: join(skillDir, 'bigbear-chain-ledger', 'scripts', 'pipelines'),
    provisionScript: join(skillDir, 'bigbear-env-bootstrap', 'scripts', 'provision.py'),
  }
}

/**
 * Resolve the workspace's provisioned interpreter (`.venv-bigbear`), falling
 * back to bare `python` when the venv is missing.
 * @param projectDir - workspace root owning the venv.
 * @param platform - process platform for the layout probe (tests inject win32).
 * @returns an interpreter command line head.
 */
export function pythonCommand(
  projectDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const venvPython = platform === 'win32'
    ? join(projectDir, '.venv-bigbear', 'Scripts', 'python.exe')
    : join(projectDir, '.venv-bigbear', 'bin', 'python')
  return existsSync(venvPython) ? venvPython : 'python'
}

/**
 * Resolve the `bigbear-test-runner` launcher: the venv console script when
 * provisioned, otherwise `python -m bigbear_test_runner` through the venv.
 * @param projectDir - workspace root owning the venv.
 * @param platform - process platform for the layout probe (tests inject win32).
 * @returns a spawn-ready command plus argument head.
 */
export function testRunnerCommand(
  projectDir: string,
  platform: NodeJS.Platform = process.platform,
): { readonly cmd: string; readonly args: readonly string[] } {
  if (platform === 'win32') {
    const exe = join(projectDir, '.venv-bigbear', 'Scripts', 'bigbear-test-runner.exe')
    if (existsSync(exe)) return { cmd: exe, args: [] }
  } else {
    const bin = join(projectDir, '.venv-bigbear', 'bin', 'bigbear-test-runner')
    if (existsSync(bin)) return { cmd: bin, args: [] }
  }
  return { cmd: pythonCommand(projectDir, platform), args: ['-m', 'bigbear_test_runner'] }
}
