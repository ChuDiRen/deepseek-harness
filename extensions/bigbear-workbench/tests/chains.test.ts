/** Behavior of the chain-ledger projection. */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectChainsSnapshot } from '../src/chains.ts'
import { tempDir, writeWebPipeline } from './helpers.ts'

test('uninitialized chains render the pipeline skeleton as pending', () => {
  const dir = tempDir()
  try {
    writeWebPipeline(dir)
    const snapshot = projectChainsSnapshot(dir.root, dir.path('pipelines'))
    const web = snapshot.chains.find(chain => chain.chain === 'web')
    assert.ok(web, 'web chain present')
    assert.equal(web.initialized, false)
    assert.deepEqual(web.steps.map(step => step.status), ['pending', 'pending', 'pending'])
    assert.equal(web.currentStepId, 'record')
    assert.equal(web.nextAction, '推进 record（页面采集）')
    assert.deepEqual(web.blockers, [])
  } finally {
    dir.dispose()
  }
})

test('ledger state merges statuses, artifacts, and notes onto pipeline steps', () => {
  const dir = tempDir()
  try {
    writeWebPipeline(dir)
    dir.write('AI-项目状态.web.json', JSON.stringify({
      chain: 'web',
      steps: [
        { id: 'record', name: '页面采集', status: 'done', artifacts: ['AI-信息采集/b1/json/page.json'], note: '' },
        { id: 'testpoint', name: '测试点分析', status: 'failed', artifacts: [], note: '扫描器超时' },
      ],
    }))
    const snapshot = projectChainsSnapshot(dir.root, dir.path('pipelines'))
    const web = snapshot.chains.find(chain => chain.chain === 'web')
    assert.ok(web)
    assert.equal(web.initialized, true)
    assert.deepEqual(web.steps.map(step => step.status), ['done', 'failed', 'pending'])
    assert.deepEqual(web.steps[0]?.artifacts, ['AI-信息采集/b1/json/page.json'])
    assert.deepEqual(web.blockers, ['testpoint: 扫描器超时'])
    // failed 是第一顺位待办（与 ledger.py next 同语义）
    assert.equal(web.currentStepId, 'testpoint')
    assert.equal(web.nextAction, '推进 testpoint（测试点分析）')
  } finally {
    dir.dispose()
  }
})

test('a torn state file degrades to the uninitialized skeleton', () => {
  const dir = tempDir()
  try {
    writeWebPipeline(dir)
    dir.write('AI-项目状态.web.json', '{"chain": "web", "steps": [')
    const snapshot = projectChainsSnapshot(dir.root, dir.path('pipelines'))
    const web = snapshot.chains.find(chain => chain.chain === 'web')
    assert.ok(web)
    assert.equal(web.initialized, false)
    assert.equal(web.currentStepId, 'record')
  } finally {
    dir.dispose()
  }
})

test('unknown state statuses fall back to pending', () => {
  const dir = tempDir()
  try {
    writeWebPipeline(dir)
    dir.write('AI-项目状态.api.json', JSON.stringify({
      chain: 'api',
      steps: [{ id: 'record', name: '接口录制', status: 'something-else', artifacts: [], note: '' }],
    }))
    const snapshot = projectChainsSnapshot(dir.root, dir.path('pipelines'))
    const api = snapshot.chains.find(chain => chain.chain === 'api')
    assert.ok(api)
    assert.equal(api.steps[0]?.status, 'pending')
  } finally {
    dir.dispose()
  }
})
