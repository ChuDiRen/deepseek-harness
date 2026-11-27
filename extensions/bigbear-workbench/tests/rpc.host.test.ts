/** Host RPC surface behavior: loopback registration, endpoint routing, and request validation. */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { registerWorkbenchRpc } from '../src/rpc.ts'
import type { WorkbenchWorkspace } from '../src/types.ts'
import { tempDir, writeWebPipeline } from './helpers.ts'

type RpcHandler = (endpoint: string, payload: unknown) => Promise<unknown>

interface RpcEnvelope {
  ok: boolean
  value?: unknown
  error?: { code: string; message: string }
}

interface FakeContext {
  readonly connection: {
    readonly rpc: {
      handle(
        channel: string,
        handler: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>,
        options: { readonly authority: 'loopback' | 'trusted-host' },
      ): () => Promise<void>
    }
  }
  inject(services: readonly string[], apply: (scoped: never) => void): void
}

function makeContext(): { ctx: FakeContext; handler(): RpcHandler; registrations: string[] } {
  const state: { handler?: RpcHandler; registrations: string[] } = { registrations: [] }
  const ctx: FakeContext = {
    connection: {
      rpc: {
        handle(channel, handler, options) {
          state.registrations.push(`${channel}:${options.authority}`)
          state.handler = handler as never
          return async () => {}
        },
      },
    },
    inject(_services, apply) {
      apply(ctx as never)
    },
  }
  return {
    ctx,
    handler: () => {
      assert.ok(state.handler, 'the rpc channel was not registered')
      return state.handler
    },
    registrations: state.registrations,
  }
}

async function rpc(
  handler: RpcHandler,
  endpoint: string,
  payload: unknown,
): Promise<RpcEnvelope> {
  // The real transport always carries a signal; pass a live one here.
  return await handler(endpoint, payload, new AbortController().signal) as RpcEnvelope
}

test('the channel registers loopback-only with connection+webServer', async () => {
  const dir = tempDir()
  try {
    const { ctx, handler, registrations } = makeContext()
    const disposer = registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => [] })
    assert.deepEqual(registrations, ['/bigbear-workbench:loopback'])
    assert.ok(handler() !== undefined)
    await disposer()
  } finally {
    dir.dispose()
  }
})

test('workspaces and chains.snapshot round-trip fixture data', async () => {
  const dir = tempDir()
  try {
    // The host resolves pipelines under <skillDir>/bigbear-chain-ledger/scripts.
    writeWebPipeline(dir, 'bigbear-chain-ledger/scripts/pipelines')
    const workspaces: readonly WorkbenchWorkspace[] = [{ id: 'w1', title: '演示', path: dir.root }]
    const { ctx, handler } = makeContext()
    registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => workspaces })
    const call = handler()

    const listed = await rpc(call, 'workspaces', {})
    assert.ok(listed.ok)
    assert.deepEqual(listed.value, { workspaces })

    const chains = await rpc(call, 'chains.snapshot', { projectDir: dir.root })
    assert.ok(chains.ok)
    const snapshot = chains.value as { chains: Array<{ chain: string; initialized: boolean }> }
    assert.deepEqual(snapshot.chains.map(chain => chain.chain), ['api', 'web'])
  } finally {
    dir.dispose()
  }
})

test('a missing projectDir is a bad request', async () => {
  const dir = tempDir()
  try {
    const { ctx, handler } = makeContext()
    registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => [] })
    const result = await rpc(handler(), 'chains.snapshot', { projectDir: join(dir.root, 'missing') })
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'bad-request')
  } finally {
    dir.dispose()
  }
})

test('env.snapshot reports an unprovisioned workspace', async () => {
  const dir = tempDir()
  try {
    const { ctx, handler } = makeContext()
    registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => [] })
    const result = await rpc(handler(), 'env.snapshot', { projectDir: dir.root })
    assert.ok(result.ok)
    assert.deepEqual(result.value, {
      venvReady: false,
      provisioned: false,
      ledgerScript: false,
      testRunnerReady: false,
      pythonCmd: 'python',
    })
  } finally {
    dir.dispose()
  }
})

test('report.read rejects files outside the workspace report directory', async () => {
  const dir = tempDir()
  try {
    dir.write('secret.html', '<html>pwn</html>')
    dir.write('AI-自动化测试报告/plan/run-1/report.html', '<html>ok</html>')
    const { ctx, handler } = makeContext()
    registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => [] })
    const call = handler()

    const rejected = await rpc(call, 'report.read', { projectDir: dir.root, path: dir.path('secret.html') })
    assert.equal(rejected.ok, false)

    const accepted = await rpc(call, 'report.read', { projectDir: dir.root, path: dir.path('AI-自动化测试报告', 'plan', 'run-1', 'report.html') })
    assert.ok(accepted.ok)
    assert.equal((accepted.value as { html: string }).html, '<html>ok</html>')
  } finally {
    dir.dispose()
  }
})

test('unknown endpoints fail with an internal error result', async () => {
  const dir = tempDir()
  try {
    const { ctx, handler } = makeContext()
    registerWorkbenchRpc(ctx as never, { skillDir: dir.root, listWorkspaces: () => [] })
    const result = await rpc(handler(), 'chains.blast', {})
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'internal')
  } finally {
    dir.dispose()
  }
})
