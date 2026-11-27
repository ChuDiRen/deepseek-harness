/** Behavior of the test-run artifact scanning. */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listPlans, projectRunsSnapshot } from '../src/runs.ts'
import { tempDir } from './helpers.ts'

function writeBatch(dir: ReturnType<typeof tempDir>, plan: string, run: string, tasks: Array<'PASS' | 'FAIL'>): void {
  dir.write(`AI-自动化测试报告/${plan}/${run}/batch_result.json`, JSON.stringify({
    plan_id: plan,
    plan_name: `${plan} 名称`,
    run_id: run,
    finished_at: '2026-11-11T10:00:00+08:00',
    pytest_exit_code: tasks.includes('FAIL') ? 1 : 0,
    flows: tasks.map((status, index) => ({
      flow_id: `flow-${index}`,
      flow_index: index,
      title: `流程 ${index}`,
      tasks: [{ task_index: 0, title: `任务 ${index}`, type: 'ui', status, reason: '' }],
    })),
  }))
  dir.write(`AI-自动化测试报告/${plan}/${run}/report.html`, '<html></html>')
}

test('finished runs report per-task statistics and report paths', () => {
  const dir = tempDir()
  try {
    writeBatch(dir, 'plan-a', '1111-run1', ['PASS', 'PASS', 'FAIL'])
    dir.write('AI-自动化测试报告/plan-a/submit.json', JSON.stringify({
      pid: 42, plan_id: 'plan-a', log: 'submit-1.log', started_at: '2026-11-11T09:00:00',
    }))
    const snapshot = projectRunsSnapshot(dir.root)
    assert.equal(snapshot.plans.length, 1)
    const plan = snapshot.plans[0]
    assert.ok(plan)
    assert.equal(plan.planId, 'plan-a')
    assert.equal(plan.submit?.pid, 42)
    assert.equal(plan.latestStatus, 'FINISHED')
    const run = plan.runs[0]
    assert.ok(run)
    assert.equal(run.pass, 2)
    assert.equal(run.fail, 1)
    assert.equal(run.total, 3)
    assert.ok(run.reportHtml !== undefined)
    assert.equal(run.exitCode, 1)
  } finally {
    dir.dispose()
  }
})

test('a run directory without batch_result.json is RUNNING', () => {
  const dir = tempDir()
  try {
    writeBatch(dir, 'plan-a', '1111-run1', ['PASS'])
    dir.mkdir('AI-自动化测试报告/plan-a/2222-run2')
    const snapshot = projectRunsSnapshot(dir.root)
    const plan = snapshot.plans[0]
    assert.ok(plan)
    assert.equal(plan.latestStatus, 'RUNNING')
    assert.equal(plan.runs[0]?.status, 'RUNNING')
    assert.equal(plan.runs[1]?.status, 'FINISHED')
  } finally {
    dir.dispose()
  }
})

test('plans enumerate meta.yaml names and skip directories without one', () => {
  const dir = tempDir()
  try {
    dir.write('AI-自动化测试计划/plan-a/meta.yaml', 'id: plan-a\nname: 冒烟计划\nsteps: []\n')
    // No meta.yaml: the runner could not submit it, so it must not be listed.
    dir.mkdir('AI-自动化测试计划/plan-b')
    const plans = listPlans(dir.root)
    assert.deepEqual(plans, [{ planId: 'plan-a', name: '冒烟计划' }])
  } finally {
    dir.dispose()
  }
})

test('an absent report directory yields an empty snapshot', () => {
  const dir = tempDir()
  try {
    assert.deepEqual(projectRunsSnapshot(dir.root), { plans: [] })
    assert.deepEqual(listPlans(dir.root), [])
  } finally {
    dir.dispose()
  }
})
