/**
 * Pure scanning of bigbear-test-runner artifacts: the plan library
 * (`AI-自动化测试计划/<plan>/meta.yaml`), submit manifests, and aggregated
 * batch results under `AI-自动化测试报告/`. The runner CLI owns these files;
 * this module only reads them, and tolerates torn or absent entries.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PlanRuns, PlanSummary, RunEntry, RunStatus } from './types.ts'

const REPORT_DIR_NAME = 'AI-自动化测试报告'
const PLAN_DIR_NAME = 'AI-自动化测试计划'

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function countTasks(batch: Record<string, unknown>): { pass: number; fail: number; total: number } {
  let pass = 0
  let fail = 0
  let total = 0
  const flows = batch.flows
  if (!Array.isArray(flows)) return { pass, fail, total }
  for (const flow of flows) {
    if (typeof flow !== 'object' || flow === null || !Array.isArray((flow as Record<string, unknown>).tasks)) continue
    for (const task of (flow as Record<string, unknown>).tasks as unknown[]) {
      if (typeof task !== 'object' || task === null) continue
      total += 1
      if ((task as Record<string, unknown>).status === 'PASS') pass += 1
      else fail += 1
    }
  }
  return { pass, fail, total }
}

/**
 * Enumerate the plan library from `meta.yaml` headers. Only the flat
 * `name:` line is read — full YAML parsing is the runner's job.
 * @param projectDir - workspace root.
 * @returns plan summaries sorted by plan id.
 */
export function listPlans(projectDir: string): PlanSummary[] {
  const planRoot = join(projectDir, PLAN_DIR_NAME)
  if (!existsSync(planRoot)) return []
  const plans: PlanSummary[] = []
  for (const entry of readdirSync(planRoot)) {
    const metaPath = join(planRoot, entry, 'meta.yaml')
    if (!existsSync(metaPath) || !statSync(metaPath).isFile()) continue
    let name = entry
    try {
      const header = readFileSync(metaPath, 'utf-8').split(/\r?\n/).find(line => /^name:\s*/.test(line))
      if (header !== undefined) name = header.replace(/^name:\s*/, '').trim().replace(/^['"]|['"]$/g, '') || entry
    } catch {
      // Keep the directory id as the display name.
    }
    plans.push({ planId: entry, name })
  }
  plans.sort((a, b) => a.planId.localeCompare(b.planId))
  return plans
}

function scanRunsForPlan(planDir: string): { runs: RunEntry[]; submit: PlanRuns['submit'] } {
  const runs: RunEntry[] = []
  let submit: PlanRuns['submit']
  const submitRaw = readJson(join(planDir, 'submit.json'))
  if (submitRaw !== undefined && typeof submitRaw.pid === 'number' && typeof submitRaw.log === 'string') {
    submit = {
      pid: submitRaw.pid,
      log: submitRaw.log,
      startedAt: asString(submitRaw.started_at),
    }
  }
  const entries = existsSync(planDir) ? readdirSync(planDir, { withFileTypes: true }) : []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const runDir = join(planDir, entry.name)
    const batch = readJson(join(runDir, 'batch_result.json'))
    const reportHtml = join(runDir, 'report.html')
    const allureIndex = join(runDir, 'allure-report', 'index.html')
    if (batch === undefined) {
      // A run directory without batch_result.json is in flight (or torn).
      runs.push({
        runDir,
        runLabel: entry.name,
        status: 'RUNNING',
        pass: 0,
        fail: 0,
        total: 0,
        ...(existsSync(reportHtml) ? { reportHtml } : {}),
        ...(existsSync(allureIndex) ? { allureIndex } : {}),
      })
      continue
    }
    const counts = countTasks(batch)
    runs.push({
      runDir,
      runLabel: entry.name,
      status: 'FINISHED',
      pass: counts.pass,
      fail: counts.fail,
      total: counts.total,
      ...(asString(batch.finished_at) === '' ? {} : { finishedAt: asString(batch.finished_at) }),
      ...(typeof batch.pytest_exit_code === 'number' ? { exitCode: batch.pytest_exit_code } : {}),
      ...(existsSync(reportHtml) ? { reportHtml } : {}),
      ...(existsSync(allureIndex) ? { allureIndex } : {}),
    })
  }
  // Newest run first: the run label embeds the timestamp.
  runs.sort((a, b) => b.runLabel.localeCompare(a.runLabel))
  return { runs, submit }
}

/**
 * Scan every plan's report directory into workbench run views.
 * @param projectDir - workspace root holding `AI-自动化测试报告/`.
 * @returns the snapshot payload for the `runs.snapshot` RPC endpoint.
 */
export function projectRunsSnapshot(projectDir: string): { plans: PlanRuns[] } {
  const reportRoot = join(projectDir, REPORT_DIR_NAME)
  if (!existsSync(reportRoot)) return { plans: [] }
  const planNames = new Map(listPlans(projectDir).map(plan => [plan.planId, plan.name]))
  const plans: PlanRuns[] = []
  for (const entry of readdirSync(reportRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const { runs, submit } = scanRunsForPlan(join(reportRoot, entry.name))
    const planName = planNames.get(entry.name)
    plans.push({
      planId: entry.name,
      ...(planName === undefined ? {} : { planName }),
      ...(submit === undefined ? {} : { submit }),
      runs,
      latestStatus: runs[0]?.status ?? null,
    })
  }
  plans.sort((a, b) => a.planId.localeCompare(b.planId))
  return { plans }
}
