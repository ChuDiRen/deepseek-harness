/**
 * The `bigbear_runner` host tool: background test-plan execution and progress
 * queries through the toolkit's `bigbear-test-runner` without shell
 * round-trips.
 *
 * Only `submit`/`status` are exposed on purpose: full plans run for tens of
 * minutes, so synchronous execution would burn the session turn and die with
 * the host process — the personas' turn contract already mandates the
 * submit-then-poll discipline. The toolkit CLI stays the kernel; this tool
 * resolves the workspace executable, injects the plugin-resolved skills dir,
 * and projects the process outcome onto the model-facing result.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Runner actions; `execute` is deliberately absent (must run detached). */
const ACTIONS = ['submit', 'status'] as const

/** Submit returns immediately; status reads a run directory. */
const RUNNER_TIMEOUT_MS = 120_000

/** Trailing characters kept from each stream so diagnostics stay bounded. */
const OUTPUT_TAIL = 4000

/** Structural view of the host tools service this plugin registers against. */
export interface HostToolsService {
  /**
   * Register one tool definition in the host plane.
   * @param definition - plain tool definition matching the host contract.
   * @returns disposer that unregisters the tool.
   */
  register(definition: RunnerToolDefinition): () => void
}

/** Model-facing parameter object. */
export interface RunnerToolArgs {
  action: (typeof ACTIONS)[number]
  project_dir: string
  plan_id: string
  workers?: number
  system_prompt?: string
}

/** Process outcome projected onto the model, always JSON-serializable. */
export interface RunnerToolResult {
  ok: boolean
  action: string
  exit_code: number
  output: string
  error: string
}

/**
 * The tool definition as the host registry consumes it. Field names mirror the
 * core `ToolDefinition` contract without importing it.
 */
export interface RunnerToolDefinition {
  readonly name: 'bigbear_runner'
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly { type: 'text', text: string }[]
  }
  execute(args: unknown, exec: { readonly signal?: AbortSignal }): Promise<RunnerToolResult>
  readonly presentCall: (args: unknown) => {
    readonly card: 'generic'
    readonly title: string
    readonly kind: 'other'
    readonly rawInput: unknown
  }
  readonly timeoutMs: number
}

/**
 * Resolve the workspace `bigbear-test-runner` executable.
 * @param projectDir - absolute project root containing `.venv-bigbear`.
 * @returns executable path; throws when the workspace is not provisioned.
 */
export function resolveRunnerCli(projectDir: string): string {
  const exe = process.platform === 'win32'
    ? join(projectDir, '.venv-bigbear', 'Scripts', 'bigbear-test-runner.exe')
    : join(projectDir, '.venv-bigbear', 'bin', 'bigbear-test-runner')
  if (existsSync(exe)) return exe
  throw new Error(
    'bigbear_runner: 工作区没有 bigbear-test-runner（.venv-bigbear 未部署）。'
    + '先按 bigbear-env-bootstrap 技能运行 provision.py --apps "test-runner"',
  )
}

/**
 * Build the runner argv for one action. `--skills-dir` is injected from the
 * plugin-resolved toolkit directory so callers never spell it out; submit
 * also pins `--debug` for complete run logs.
 * @param exe - resolved bigbear-test-runner executable.
 * @param args - validated tool arguments.
 * @param skillsDir - toolkit skills dir injected by the plugin.
 * @returns complete child argv.
 */
export function buildRunnerArgv(
  exe: string,
  args: RunnerToolArgs,
  skillsDir: string,
): readonly string[] {
  const argv = [exe, '--project-dir', args.project_dir, '--plan-id', args.plan_id]
  if (skillsDir !== '') argv.push('--skills-dir', skillsDir)
  if (args.action === 'submit') {
    argv.push('--submit', '--debug')
    if (args.workers !== undefined) argv.push('--workers', String(args.workers))
    if (args.system_prompt) argv.push('--system-prompt', args.system_prompt)
  }
  if (args.action === 'status') argv.push('--status')
  return argv
}

/**
 * Run one runner action and project its outcome. Nonzero exit is a normal
 * failure the model must read (missing run, bad plan id), so it resolves as
 * `ok: false` instead of throwing; only a missing CLI or a spawn failure
 * throws.
 * @param exe - resolved bigbear-test-runner executable.
 * @param args - validated tool arguments.
 * @param skillsDir - toolkit skills dir injected by the plugin.
 * @param signal - host cancellation signal forwarded to the child.
 * @returns structured process outcome.
 */
export async function runRunner(
  exe: string,
  args: RunnerToolArgs,
  skillsDir: string,
  signal: AbortSignal | undefined,
): Promise<RunnerToolResult> {
  const argv = [...buildRunnerArgv(exe, args, skillsDir)]
  const command = argv[0]
  return await new Promise<RunnerToolResult>((resolvePromise, rejectPromise) => {
    const child = spawn(command, argv.slice(1), {
      cwd: args.project_dir,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => child.kill('SIGKILL'), RUNNER_TIMEOUT_MS)
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      rejectPromise(new Error(`bigbear_runner: 无法启动 ${command}: ${error.message}`))
    })
    child.on('close', (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolvePromise({
        ok: code === 0,
        action: args.action,
        exit_code: code ?? -1,
        output: stdout.slice(-OUTPUT_TAIL),
        error: stderr.slice(-OUTPUT_TAIL),
      })
    })
  })
}

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'project_dir', 'plan_id'],
  properties: {
    action: {
      type: 'string',
      enum: [...ACTIONS],
      description: 'submit 后台提交执行（立即返回日志与 pid）| status 查询最近一次运行进度',
    },
    project_dir: {
      type: 'string',
      description: '项目工作区根绝对路径（内含 AI-自动化测试计划 与 .venv-bigbear）',
    },
    plan_id: {
      type: 'string',
      description: '测试计划 ID，对应 AI-自动化测试计划/<plan_id>/meta.yaml',
    },
    workers: {
      type: 'integer',
      description: 'submit 的 Flow 级并行 worker 数（xdist）；省略则按计划策略执行',
    },
    system_prompt: {
      type: 'string',
      description: 'submit 追加给执行 agent 的补充约束（如 api 链的 CLI 调用纪律）',
    },
  },
} as const

const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'action', 'exit_code', 'output', 'error'],
  properties: {
    ok: { type: 'boolean' },
    action: { type: 'string' },
    exit_code: { type: 'integer' },
    output: { type: 'string' },
    error: { type: 'string' },
  },
} as const

/**
 * Assemble the `bigbear_runner` tool definition.
 * @param skillsDir - toolkit skills dir resolved by the plugin at registration.
 * @returns registry-ready tool definition.
 */
export function buildRunnerTool(skillsDir: string): RunnerToolDefinition {
  return {
    name: 'bigbear_runner',
    description: (
      '大熊测试执行器：后台提交测试计划或查询运行进度。'
      + 'submit 立即返回（日志路径与 pid），用 status 轮询到 batch_result.json 出现；'
      + 'task FAIL 只记该 task 并继续，一次执行即全量覆盖。'
      + '取代旧的 bigbear-test-runner 命令行调用；不支持同步执行——长跑必须后台。'
    ),
    parameters: TOOL_PARAMETERS,
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render(_args, value) {
        const result = value as RunnerToolResult
        const head = result.ok
          ? `执行器 ${result.action} 完成`
          : `执行器 ${result.action} 未过（exit ${result.exit_code}）`
        const body = result.output.trim().slice(-1500)
        const stderrTail = result.error.trim() !== '' ? `\n[stderr] ${result.error.trim().slice(-400)}` : ''
        return [{ type: 'text', text: `${head}\n${body}${stderrTail}` }]
      },
    },
    async execute(rawArgs, exec) {
      const args = rawArgs as RunnerToolArgs
      const exe = resolveRunnerCli(args.project_dir)
      return await runRunner(exe, args, skillsDir, exec.signal)
    },
    presentCall(args) {
      const action = typeof (args as { action?: string }).action === 'string'
        ? (args as { action: string }).action
        : '?'
      return { card: 'generic' as const, title: `大熊执行器 · ${action}`, kind: 'other' as const, rawInput: args }
    },
    timeoutMs: RUNNER_TIMEOUT_MS,
  }
}

/**
 * Register the runner tool on the host tools service.
 * @param tools - host tools service.
 * @param skillsDir - toolkit skills dir resolved by the plugin.
 * @returns disposer that unregisters the tool.
 */
export function registerRunnerTool(tools: HostToolsService, skillsDir: string): () => void {
  return tools.register(buildRunnerTool(skillsDir))
}
