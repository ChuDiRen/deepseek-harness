#!/usr/bin/env node
/**
 * bigbear MCP server — 把链路账本、YAML 门禁、HTML 报告渲染暴露成 typed MCP 工具。
 *
 * 传输：stdio，newline 分隔的 JSON-RPC 2.0（MCP stdio 约定）。零 npm 依赖：
 * 只用 node: 内置模块。所有实际操作 shell out 到工作区 venv 的 Python
 * （<project_dir>/.venv-bigbear），复用 bigbear-chain-ledger / report 技能的同一
 * 实现，与技能脚本共享同一状态文件与门禁语义。
 *
 * 工具面（宿主里显示为 mcp__bigbear__<name>）：
 * - ledger_init    建账（幂等）
 * - ledger_show    全表 + 下一个待办
 * - ledger_next    下一个待办
 * - ledger_advance 推进步骤（done 必须过门禁，force 留痕）
 * - validate_yaml  任意 glob 的 YAML 批量校验
 * - render_report  batch_result.json 批次目录 → report.html
 *
 * 由 @deepseek-ai/dsh-mcp-client 以 stdio 方式拉起；命令行直接运行亦可（交互调试）。
 */

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
// apps/bigbear-mcp-server → 工具箱根 → 技能库目录（与 dsh-bigbear-agents 的 sibling 约定一致）
const toolkitRoot = resolve(here, '..', '..')
const ledgerScript = resolve(here, '..', '..', '.claude', 'skills', 'bigbear-chain-ledger', 'scripts', 'ledger.py')
const validateScript = resolve(here, '..', '..', '.claude', 'skills', 'bigbear-chain-ledger', 'scripts', 'validate_yaml.py')
const renderScript = resolve(here, '..', '..', '.claude', 'skills', 'bigbear-report-generate-html', 'scripts', 'render_html_report.py')

/** 解析项目 venv 的 Python；没建 venv 时回退系统 python（由调用方承担后果）。 */
function venvPython(projectDir) {
  const sub = process.platform === 'win32' ? 'Scripts' : 'bin'
  const exe = process.platform === 'win32' ? 'python.exe' : 'python'
  const candidate = resolve(projectDir, '.venv-bigbear', sub, exe)
  return existsSync(candidate) ? candidate : 'python'
}

/** 跑一条 Python 脚本，收齐 stdout；退出码非 0 时把 stderr 作为 MCP 工具错误返回。 */
function runPython(projectDir, script, args) {
  return new Promise((resolvePromise) => {
    const python = venvPython(projectDir)
    const child = spawn(python, [script, ...args], {
      cwd: projectDir,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      resolvePromise({ ok: false, output: `无法启动 ${python}: ${error.message}` })
    })
    child.on('close', (code) => {
      resolvePromise({ ok: code === 0, output: (stdout + '\n' + stderr).trim() })
    })
  })
}

/** 每个 MCP 工具一个入参 schema 与一个实现；实现统一返回 { ok, output }。 */
const TOOLS = [
  {
    name: 'ledger_init',
    description: '建立大熊链路账本（幂等；已有账直接返回当前进度）。chain: api|web|app',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string', description: '项目根绝对路径' },
        chain: { type: 'string', enum: ['api', 'web', 'app'] },
        reset: { type: 'boolean', description: '覆盖已有账本重开，默认 false' },
      },
      required: ['project_dir', 'chain'],
    },
    run({ project_dir, chain, reset }) {
      const args = ['init', '--chain', chain, '--project-dir', project_dir]
      if (reset) args.push('--reset')
      return runPython(project_dir, ledgerScript, args)
    },
  },
  {
    name: 'ledger_show',
    description: '打印链路账本全表（每步状态/产物/备注）与下一个待办步骤。多链账本并存时必须传 chain',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string' },
        chain: { type: 'string', enum: ['api', 'web', 'app'], description: '链；省略时仅一份账本可自动定位' },
      },
      required: ['project_dir'],
    },
    run({ project_dir, chain }) {
      const args = ['show', '--project-dir', project_dir]
      if (chain) args.push('--chain', chain)
      return runPython(project_dir, ledgerScript, args)
    },
  },
  {
    name: 'ledger_next',
    description: '返回链路下一个待办步骤 id 与名称（断点续跑入口）。多链账本并存时必须传 chain',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string' },
        chain: { type: 'string', enum: ['api', 'web', 'app'], description: '链；省略时仅一份账本可自动定位' },
      },
      required: ['project_dir'],
    },
    run({ project_dir, chain }) {
      const args = ['next', '--project-dir', project_dir]
      if (chain) args.push('--chain', chain)
      return runPython(project_dir, ledgerScript, args)
    },
  },
  {
    name: 'ledger_advance',
    description: '推进账本步骤。status=done 时必须先过该步产物门禁（force 显式豁免并留痕）',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string' },
        step: { type: 'string', description: '步骤 id，如 plan / execute' },
        status: { type: 'string', enum: ['done', 'failed'] },
        artifacts: { type: 'array', items: { type: 'string' }, description: '要登记的产物相对路径' },
        note: { type: 'string' },
        force: { type: 'boolean', description: '豁免门禁（账本留痕），默认 false' },
        chain: { type: 'string', enum: ['api', 'web', 'app'], description: '链；多链账本并存时必须传' },
      },
      required: ['project_dir', 'step', 'status'],
    },
    run({ project_dir, step, status, artifacts = [], note = '', force = false, chain }) {
      const args = ['advance', '--step', step, '--status', status, '--project-dir', project_dir]
      if (chain) args.push('--chain', chain)
      for (const artifact of artifacts) args.push('--artifact', artifact)
      if (note) args.push('--note', note)
      if (force) args.push('--force')
      return runPython(project_dir, ledgerScript, args)
    },
  },
  {
    name: 'validate_yaml',
    description: '对项目内任意 glob 的 YAML 文件逐个 safe_load 校验，全部可解析才算通过',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string' },
        pattern: { type: 'string', description: '相对项目根的 glob，如 AI-自动化测试用例/api/**/*.yaml' },
      },
      required: ['project_dir', 'pattern'],
    },
    run({ project_dir, pattern }) {
      return runPython(project_dir, validateScript, ['--project-dir', project_dir, '--pattern', pattern])
    },
  },
  {
    name: 'render_report',
    description: '把含 batch_result.json 的测试报告批次目录渲染为 report.html（bigbear-report-generate-html）',
    inputSchema: {
      type: 'object',
      properties: {
        project_dir: { type: 'string' },
        batch_dir: { type: 'string', description: '含 batch_result.json 的批次目录' },
      },
      required: ['project_dir', 'batch_dir'],
    },
    run({ project_dir, batch_dir }) {
      return runPython(project_dir, renderScript, [batch_dir])
    },
  },
]

function toolResult(text, isError = false) {
  const content = [{ type: 'text', text }]
  return isError ? { content, isError: true } : { content }
}

async function dispatch(request) {
  const { method, id, params } = request
  if (method === 'initialize') {
    return {
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'bigbear', version: '0.1.0' },
      },
    }
  }
  if (method === 'tools/list') {
    return {
      id,
      result: {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      },
    }
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params?.name)
    if (tool === undefined) {
      return { id, result: toolResult(`未知工具: ${String(params?.name)}`, true) }
    }
    try {
      const outcome = await tool.run(params?.arguments ?? {})
      return { id, result: toolResult(outcome.output, !outcome.ok) }
    } catch (error) {
      return { id, result: toolResult(`工具执行异常: ${String(error)}`, true) }
    }
  }
  if (method === 'ping') {
    return { id, result: {} }
  }
  if (id !== undefined) {
    return { id, error: { code: -32601, message: `method not found: ${String(method)}` } }
  }
  return undefined
}

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    const text = line.trim()
    if (text === '') continue
    let request
    try {
      request = JSON.parse(text)
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n')
      continue
    }
    const response = await dispatch(request)
    if (response !== undefined) {
      process.stdout.write(JSON.stringify(response) + '\n')
    }
  }
}

main().catch((error) => {
  process.stderr.write(`bigbear-mcp-server 启动失败: ${String(error)}\n`)
  process.exit(1)
})
