/**
 * The `bigbear_ledger` host tool: typed access to the bigbear chain ledger
 * (init/show/next/start/check/advance) without shell round-trips.
 *
 * The Python script under the toolkit's `bigbear-chain-ledger` skill stays the
 * kernel — per-chain state files, O_EXCL locking, and gate checking already
 * live there and are shared with the optional MCP server. This tool only
 * resolves a Python interpreter (workspace venv first), spawns the script, and
 * projects its process outcome onto the model-facing result. The definition is
 * a plain object matching the host `ctx.tools.register` contract, keeping this
 * extension free of build-time harness imports.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Ledger actions the tool exposes; each maps to one ledger.py subcommand. */
const ACTIONS = ['init', 'show', 'next', 'start', 'check', 'advance'] as const

/** Bigbear chain identifiers; `init` requires one, other actions may omit it. */
const CHAINS = ['api', 'web', 'app'] as const

/** Upper bound for one ledger invocation; gate globs over large trees stay well under it. */
const LEDGER_TIMEOUT_MS = 60_000

/** Trailing characters kept from each stream so diagnostics stay bounded. */
const OUTPUT_TAIL = 4000

/** Structural view of the host tools service this plugin registers against. */
export interface HostToolsService {
  /**
   * Register one tool definition in the host plane.
   * @param definition - plain tool definition matching the host contract.
   * @returns disposer that unregisters the tool.
   */
  register(definition: LedgerToolDefinition): () => void
}

/** Model-facing parameter object; `action`/`project_dir` are always required. */
export interface LedgerToolArgs {
  action: (typeof ACTIONS)[number]
  project_dir: string
  chain?: (typeof CHAINS)[number]
  step?: string
  status?: 'done' | 'failed'
  artifacts?: readonly string[]
  note?: string
  force?: boolean
}

/** Process outcome projected onto the model, always JSON-serializable. */
export interface LedgerToolResult {
  ok: boolean
  action: string
  exit_code: number
  output: string
  error: string
}

/**
 * The tool definition as the host registry consumes it. Field names mirror the
 * core `ToolDefinition` contract (name/description/parameters/output/execute/
 * presentCall) without importing it.
 */
export interface LedgerToolDefinition {
  readonly name: 'bigbear_ledger'
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly { type: 'text', text: string }[]
  }
  execute(args: unknown, exec: { readonly signal?: AbortSignal }): Promise<LedgerToolResult>
  readonly presentCall: (args: unknown) => {
    readonly card: 'generic'
    readonly title: string
    readonly kind: 'other'
    readonly rawInput: unknown
  }
  readonly timeoutMs: number
}

/**
 * Resolve the Python interpreter that runs the ledger kernel. The workspace
 * venv wins (its site-packages carry PyYAML for the YAML gates); system
 * interpreters are the fallback for pre-bootstrap sessions.
 * @param projectDir - absolute project root containing `.venv-bigbear`.
 * @returns interpreter argv[0]; throws when nothing usable is present.
 */
export function resolveLedgerPython(projectDir: string): string {
  const venvPython = process.platform === 'win32'
    ? join(projectDir, '.venv-bigbear', 'Scripts', 'python.exe')
    : join(projectDir, '.venv-bigbear', 'bin', 'python')
  if (existsSync(venvPython)) return venvPython
  for (const candidate of ['python3', 'python']) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    'bigbear_ledger: 没有可用的 Python 解释器（工作区 .venv-bigbear 不存在且 PATH 无 python）。'
    + '先运行 bigbear-env-bootstrap 的 provision.py 建立工作区环境',
  )
}

/**
 * Validate one action's required parameters beyond the JSON-schema enums.
 * @param args - parsed tool arguments.
 * @returns human-readable violation list; empty when the call is well-formed.
 */
export function validateLedgerArgs(args: LedgerToolArgs): readonly string[] {
  const problems: string[] = []
  if (args.action === 'init' && args.chain === undefined) {
    problems.push('init 需要 chain（api|web|app）')
  }
  if ((args.action === 'start' || args.action === 'check' || args.action === 'advance') && !args.step) {
    problems.push(`${args.action} 需要 step（步骤 id）`)
  }
  if (args.action === 'advance' && args.status === undefined) {
    problems.push('advance 需要 status（done|failed）')
  }
  return problems
}

/**
 * Build the ledger argv for one action against the toolkit kernel script.
 * @param scriptPath - absolute ledger.py path inside the toolkit skill tree.
 * @param args - validated tool arguments.
 * @returns complete child argv.
 */
export function buildLedgerArgv(scriptPath: string, args: LedgerToolArgs): readonly string[] {
  const argv = [scriptPath, args.action, '--project-dir', args.project_dir]
  if (args.chain !== undefined) argv.push('--chain', args.chain)
  if (args.step !== undefined) argv.push('--step', args.step)
  if (args.status !== undefined) argv.push('--status', args.status)
  for (const artifact of args.artifacts ?? []) argv.push('--artifact', artifact)
  if (args.note !== undefined && args.note !== '') argv.push('--note', args.note)
  if (args.force === true) argv.push('--force')
  return argv
}

/**
 * Run one ledger action and project its outcome. Exit code 2 is a normal
 * gate/parameter failure the model must read and react to, so it resolves as
 * `ok: false` instead of throwing; only a missing interpreter or a spawn
 * failure throws.
 * @param scriptPath - absolute ledger.py path.
 * @param args - validated tool arguments.
 * @param signal - host cancellation signal forwarded to the child.
 * @returns structured process outcome.
 */
export async function runLedger(
  scriptPath: string,
  args: LedgerToolArgs,
  signal: AbortSignal | undefined,
): Promise<LedgerToolResult> {
  const python = resolveLedgerPython(args.project_dir)
  const argv = buildLedgerArgv(scriptPath, args)
  return await new Promise<LedgerToolResult>((resolvePromise, rejectPromise) => {
    const child = spawn(python, argv, {
      cwd: args.project_dir,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => child.kill('SIGKILL'), LEDGER_TIMEOUT_MS)
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      rejectPromise(new Error(`bigbear_ledger: 无法启动 ${python}: ${error.message}`))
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
  required: ['action', 'project_dir'],
  properties: {
    action: {
      type: 'string',
      enum: [...ACTIONS],
      description: 'init 建账 | show 全表 | next 下一个待办 | start 标记进行中 | check 跑门禁 | advance 推进步骤',
    },
    project_dir: {
      type: 'string',
      description: '项目根绝对路径（账本与 AI-* 产物所在目录）',
    },
    chain: {
      type: 'string',
      enum: [...CHAINS],
      description: '链；init 必填，其余动作在多链账本并存时必填，省略则自动定位唯一账本',
    },
    step: {
      type: 'string',
      description: '步骤 id（start/check/advance 必填），如 record / plan / execute',
    },
    status: {
      type: 'string',
      enum: ['done', 'failed'],
      description: 'advance 的目标状态；done 必须先过门禁（--force 显式豁免留痕）',
    },
    artifacts: {
      type: 'array',
      items: { type: 'string' },
      description: 'advance 时登记的产物相对路径（可多条）',
    },
    note: {
      type: 'string',
      description: 'advance 时附注的一句话结论',
    },
    force: {
      type: 'boolean',
      description: 'advance 豁免门禁（账本留痕），默认 false',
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
 * Assemble the `bigbear_ledger` tool definition against one resolved toolkit.
 * @param skillDir - toolkit skill directory (the ledger kernel lives under it).
 * @returns registry-ready tool definition.
 */
export function buildLedgerTool(skillDir: string): LedgerToolDefinition {
  const scriptPath = join(skillDir, 'bigbear-chain-ledger', 'scripts', 'ledger.py')
  return {
    name: 'bigbear_ledger',
    description: (
      '大熊链路账本：查询与推进 API/Web/APP 自动化链路的带门禁步骤台账'
      + '（record→…→report）。状态按链分文件（AI-项目状态.<chain>.json），'
      + '写操作自带锁；advance 到 done 会先校验该步产物门禁。'
      + '取代旧的 python ledger.py 命令行调用。'
    ),
    parameters: TOOL_PARAMETERS,
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render(_args, value) {
        const result = value as LedgerToolResult
        const head = result.ok
          ? `账本 ${result.action} 完成`
          : `账本 ${result.action} 未过（exit ${result.exit_code}）`
        // 模型读的是 render 文本而非原始 process 输出：带全量 stdout（尾部截断保护），
        // 否则 show/next 的分步明细到不了模型，判不了终态。
        const body = result.output.trim().slice(-1500)
        const stderrTail = result.error.trim() !== '' ? `\n[stderr] ${result.error.trim().slice(-400)}` : ''
        return [{ type: 'text', text: `${head}\n${body}${stderrTail}` }]
      },
    },
    async execute(rawArgs, exec) {
      const args = rawArgs as LedgerToolArgs
      const problems = validateLedgerArgs(args)
      if (problems.length > 0) throw new Error(`bigbear_ledger 参数不完整: ${problems.join('；')}`)
      return await runLedger(scriptPath, args, exec.signal)
    },
    presentCall(args) {
      const action = typeof (args as { action?: string }).action === 'string'
        ? (args as { action: string }).action
        : '?'
      return { card: 'generic' as const, title: `大熊账本 · ${action}`, kind: 'other' as const, rawInput: args }
    },
    timeoutMs: LEDGER_TIMEOUT_MS,
  }
}

/**
 * Register the ledger tool on the host tools service.
 * @param tools - host tools service.
 * @param skillDir - toolkit skill directory resolved by the plugin.
 * @returns disposer that unregisters the tool.
 */
export function registerLedgerTool(tools: HostToolsService, skillDir: string): () => void {
  return tools.register(buildLedgerTool(skillDir))
}
