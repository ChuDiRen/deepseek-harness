/**
 * The `bigbear_browser` host tool: AI-vision browser driving through the
 * toolkit's `bigbear-web-cli` without shell round-trips.
 *
 * The Python CLI stays the kernel — browser resolution, CDP lifecycle, AI
 * element location, and the doctor diagnostics all live there. This tool only
 * resolves the CLI executable from the workspace venv, maps one typed action
 * onto its argv, and projects the process outcome onto the model-facing
 * result. The definition is a plain object matching the host
 * `ctx.tools.register` contract, keeping this extension free of build-time
 * harness imports.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Browser tool actions; each maps to one bigbear-web-cli subcommand. */
const ACTIONS = [
  'start', 'navigate', 'click', 'input', 'scroll', 'screenshot',
  'batch', 'get', 'close', 'kill', 'doctor',
] as const

/** Actions that must not run concurrently with a different CDP port… documented via the port param. */
const DEFAULT_PORT = 9300

/** AI-vision actions call the gateway; plain driving actions finish far earlier. */
const BROWSER_TIMEOUT_MS = 240_000

/** Trailing characters kept from each stream so diagnostics stay bounded. */
const OUTPUT_TAIL = 4000

/** Structural view of the host tools service this plugin registers against. */
export interface HostToolsService {
  /**
   * Register one tool definition in the host plane.
   * @param definition - plain tool definition matching the host contract.
   * @returns disposer that unregisters the tool.
   */
  register(definition: BrowserToolDefinition): () => void
}

/** Model-facing parameter object; `action`/`project_dir` are always required. */
export interface BrowserToolArgs {
  action: (typeof ACTIONS)[number]
  project_dir: string
  port?: number
  url?: string
  element?: string
  text?: string
  direction?: 'up' | 'down' | 'left' | 'right'
  count?: number
  region?: string
  enhanced?: string
  description?: string
  instructions?: readonly string[]
  output?: string
  no_launch?: boolean
  user_data_dir?: string
}

/** Process outcome projected onto the model, always JSON-serializable. */
export interface BrowserToolResult {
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
export interface BrowserToolDefinition {
  readonly name: 'bigbear_browser'
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly { type: 'text', text: string }[]
  }
  execute(args: unknown, exec: { readonly signal?: AbortSignal }): Promise<BrowserToolResult>
  readonly presentCall: (args: unknown) => {
    readonly card: 'generic'
    readonly title: string
    readonly kind: 'other'
    readonly rawInput: unknown
  }
  readonly timeoutMs: number
}

/**
 * Resolve the workspace `bigbear-web-cli` executable. Provisioned venvs place
 * the console script under `Scripts`/`bin` exactly like the ledger venv python.
 * @param projectDir - absolute project root containing `.venv-bigbear`.
 * @returns executable path; throws when the workspace is not provisioned.
 */
export function resolveBrowserCli(projectDir: string): string {
  const exe = process.platform === 'win32'
    ? join(projectDir, '.venv-bigbear', 'Scripts', 'bigbear-web-cli.exe')
    : join(projectDir, '.venv-bigbear', 'bin', 'bigbear-web-cli')
  if (existsSync(exe)) return exe
  throw new Error(
    'bigbear_browser: 工作区没有 bigbear-web-cli（.venv-bigbear 未部署）。'
    + '先按 bigbear-env-bootstrap 技能运行 provision.py --apps "web-record,web-cli,test-runner" --playwright',
  )
}

/**
 * Validate one action's required parameters beyond the JSON-schema enums.
 * @param args - parsed tool arguments.
 * @returns human-readable violation list; empty when the call is well-formed.
 */
export function validateBrowserArgs(args: BrowserToolArgs): readonly string[] {
  const problems: string[] = []
  if (args.action === 'navigate' && !args.url) problems.push('navigate 需要 url')
  if (args.action === 'click' && !args.element) problems.push('click 需要 element（元素描述）')
  if (args.action === 'input' && (!args.element || args.text === undefined)) {
    problems.push('input 需要 element + text')
  }
  if (args.action === 'scroll' && !args.direction) problems.push('scroll 需要 direction（up|down|left|right）')
  if (args.action === 'screenshot' && !args.output) problems.push('screenshot 需要 output（保存路径）')
  if (args.action === 'batch' && (!args.instructions || args.instructions.length === 0)) {
    problems.push('batch 需要 instructions（["click 描述", "input 描述::值", ...]）')
  }
  if (args.action === 'get' && !args.description) problems.push('get 需要 description（区域描述）')
  return problems
}

/**
 * Build the web-cli argv for one action. Global `--port` precedes the
 * subcommand so every call stays pinned to its Flow's CDP port.
 * @param exe - resolved bigbear-web-cli executable.
 * @param args - validated tool arguments.
 * @returns complete child argv.
 */
export function buildBrowserArgv(exe: string, args: BrowserToolArgs): readonly string[] {
  const argv = [exe, '--port', String(args.port ?? DEFAULT_PORT)]
  switch (args.action) {
    case 'start':
      argv.push('start')
      if (args.user_data_dir) argv.push('--user-data-dir', args.user_data_dir)
      break
    case 'navigate':
      argv.push('navigate', args.url ?? '')
      break
    case 'click':
      argv.push('click', args.element ?? '')
      if (args.enhanced) argv.push('--enhanced', args.enhanced)
      break
    case 'input':
      argv.push('input', args.element ?? '', args.text ?? '')
      if (args.enhanced) argv.push('--enhanced', args.enhanced)
      break
    case 'scroll':
      argv.push('scroll', args.direction ?? 'down')
      if (args.region) argv.push('--region', args.region)
      if (args.count !== undefined) argv.push('--count', String(args.count))
      break
    case 'screenshot':
      argv.push('screenshot', args.output ?? '')
      break
    case 'batch':
      argv.push('batch', ...(args.instructions ?? []))
      break
    case 'get':
      argv.push('get', args.description ?? '')
      break
    case 'close':
      argv.push('close')
      break
    case 'kill':
      argv.push('kill')
      break
    case 'doctor':
      argv.push('doctor')
      if (args.no_launch === true) argv.push('--no-launch')
      break
  }
  return argv
}

/**
 * Run one browser action and project its outcome. Nonzero exit is a normal
 * failure the model must read (doctor findings, AI location miss), so it
 * resolves as `ok: false` instead of throwing; only a missing CLI or a spawn
 * failure throws.
 * @param exe - resolved bigbear-web-cli executable.
 * @param args - validated tool arguments.
 * @param signal - host cancellation signal forwarded to the child.
 * @returns structured process outcome.
 */
export async function runBrowser(
  exe: string,
  args: BrowserToolArgs,
  signal: AbortSignal | undefined,
): Promise<BrowserToolResult> {
  const argv = [...buildBrowserArgv(exe, args)]
  const command = argv[0]
  return await new Promise<BrowserToolResult>((resolvePromise, rejectPromise) => {
    const child = spawn(command, argv.slice(1), {
      cwd: args.project_dir,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => child.kill('SIGKILL'), BROWSER_TIMEOUT_MS)
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      rejectPromise(new Error(`bigbear_browser: 无法启动 ${command}: ${error.message}`))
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
      description:
        'start 连接/启动浏览器 | navigate 打开网址 | click AI点击元素 | input AI输入文本 | '
        + 'scroll 滚动 | screenshot 截图 | batch 批量并行操作 | get 读取区域内容 | '
        + 'close 关页面 | kill 按端口清理残留浏览器进程 | doctor 环境体检',
    },
    project_dir: {
      type: 'string',
      description: '项目工作区根绝对路径（内含 .venv-bigbear）',
    },
    port: {
      type: 'integer',
      description: 'CDP 端口，默认 9300；并行 Flow 必须各用独占端口（如 9300+flow序号×10）',
    },
    url: { type: 'string', description: 'navigate 的目标网址' },
    element: { type: 'string', description: 'click/input 的元素自然语言描述' },
    text: { type: 'string', description: 'input 要输入的文本' },
    direction: {
      type: 'string',
      enum: ['up', 'down', 'left', 'right'],
      description: 'scroll 的方向',
    },
    count: { type: 'integer', description: 'scroll 的滚动次数，默认 1' },
    region: { type: 'string', description: 'scroll 的区域描述，AI 识别后聚焦滚动' },
    enhanced: { type: 'string', description: 'click/input 的元素查找加强说明' },
    description: { type: 'string', description: 'get 的区域描述，如"标题下方的正文"' },
    instructions: {
      type: 'array',
      items: { type: 'string' },
      description: 'batch 的指令列表，格式 "click 描述" 或 "input 描述::值"',
    },
    output: { type: 'string', description: 'screenshot 的保存路径' },
    no_launch: { type: 'boolean', description: 'doctor 跳过实启验证，只查配置与端口' },
    user_data_dir: { type: 'string', description: 'start 的独立用户数据目录（保持登录态）' },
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
 * Assemble the `bigbear_browser` tool definition.
 * @returns registry-ready tool definition.
 */
export function buildBrowserTool(): BrowserToolDefinition {
  return {
    name: 'bigbear_browser',
    description: (
      '大熊 AI 视觉浏览器：连接/驱动工作区浏览器完成网页操作与读取'
      + '（打开网址、按描述点击/输入、滚动、截图、批量操作、读取区域内容）。'
      + '动作经 bigbear-web-cli 执行，可执行文件由工作区环境清单解析。'
      + '取代旧的 bigbear-web-cli 命令行调用；收尾清理用 action=kill。'
    ),
    parameters: TOOL_PARAMETERS,
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render(_args, value) {
        const result = value as BrowserToolResult
        const head = result.ok
          ? `浏览器 ${result.action} 完成`
          : `浏览器 ${result.action} 未过（exit ${result.exit_code}）`
        const body = result.output.trim().slice(-1500)
        const stderrTail = result.error.trim() !== '' ? `\n[stderr] ${result.error.trim().slice(-400)}` : ''
        return [{ type: 'text', text: `${head}\n${body}${stderrTail}` }]
      },
    },
    async execute(rawArgs, exec) {
      const args = rawArgs as BrowserToolArgs
      const problems = validateBrowserArgs(args)
      if (problems.length > 0) throw new Error(`bigbear_browser 参数不完整: ${problems.join('；')}`)
      const exe = resolveBrowserCli(args.project_dir)
      return await runBrowser(exe, args, exec.signal)
    },
    presentCall(args) {
      const action = typeof (args as { action?: string }).action === 'string'
        ? (args as { action: string }).action
        : '?'
      return { card: 'generic' as const, title: `大熊浏览器 · ${action}`, kind: 'other' as const, rawInput: args }
    },
    timeoutMs: BROWSER_TIMEOUT_MS,
  }
}

/**
 * Register the browser tool on the host tools service.
 * @param tools - host tools service.
 * @returns disposer that unregisters the tool.
 */
export function registerBrowserTool(tools: HostToolsService): () => void {
  return tools.register(buildBrowserTool())
}
