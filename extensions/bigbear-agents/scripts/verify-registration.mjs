#!/usr/bin/env node
/**
 * Registration smoke test for dsh-bigbear-agents: loads the built `lib/index.js`
 * and asserts the three bigbear presets register against a mock host context.
 *
 * Checks the usability contract, not internals:
 * - `apply()` activates without throwing;
 * - the test-mode preset id (bigbear-test) registers;
 * - each persona row's prefix has the toolkit skill directory substituted for
 *   `{{BIGBEAR_SKILL_DIR}}` (no placeholder left) and keeps the agent's
 *   distinctive opening line;
 * - the skill row mounts the resolved toolkit directory;
 * - one `shellEnv` contributor is registered under the extension's name.
 *
 * Run after `tsdown` from the repository root:
 *   node extensions/bigbear-agents/scripts/verify-registration.mjs
 * Exits 0 on pass; on failure prints each diagnostic and exits 1.
 */

import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const extensionRoot = resolve(here, '..')
const libEntry = resolve(extensionRoot, 'lib', 'index.js')

const problems = []
const note = (message) => problems.push(message)

if (!existsSync(libEntry)) {
  console.error(`verify: ${libEntry} is missing — run tsdown first`)
  process.exit(1)
}

const registered = []
const shellEnvContributors = []
const registeredTools = []
const reflectRegistry = {
  agentPresets: {
    async register(definition) {
      registered.push(definition)
      return async () => {}
    },
  },
  shellEnv: {
    register(contributor) {
      shellEnvContributors.push(contributor)
      return () => {}
    },
  },
  logger: {
    info() {},
    warn() {},
  },
}
const ctx = {
  effect(dispose, label) {
    if (typeof dispose !== 'function') note(`effect "${label}" did not receive a disposer function`)
  },
  reflect: {
    get(name, strict) {
      if (strict === false) return reflectRegistry[name]
      return reflectRegistry[name]
    },
  },
  tools: {
    register(definition) {
      registeredTools.push(definition)
      return () => {}
    },
  },
  logger: reflectRegistry.logger,
}

let mod
try {
  mod = await import(pathToFileURL(libEntry).href)
} catch (error) {
  console.error(`verify: importing lib/index.js threw: ${error?.stack ?? error}`)
  process.exit(1)
}

if (mod.name !== 'bigbear-agents') note(`lib exports name ${JSON.stringify(mod.name)}, expected "bigbear-agents"`)
if (typeof mod.apply !== 'function') note('lib exports no apply() function')
if (typeof mod.Config === 'undefined') note('lib exports no Config schema')

if (typeof mod.apply === 'function') {
  try {
    await mod.apply(ctx, {})
  } catch (error) {
    note(`apply() threw: ${error?.stack ?? error}`)
  }
  // enableMcp 路径:打开开关后每个 preset 应多挂一个 dsh-mcp-client 行。
  const withMcp = []
  const mcpCtx = {
    effect() {},
    reflect: {
      get(name) {
        if (name === 'agentPresets') {
          return { async register(definition) { withMcp.push(definition); return async () => {} } }
        }
        if (name === 'shellEnv') return { register() { return () => {} } }
        return undefined
      },
    },
    tools: { register() { return () => {} } },
    logger: { info() {}, warn() {} },
  }
  try {
    await mod.apply(mcpCtx, { enableMcp: true })
  } catch (error) {
    note(`apply(enableMcp) threw: ${error?.stack ?? error}`)
  }
  const rows = withMcp.flatMap((preset) => preset.plugins ?? [])
  const mcpRows = rows.filter((row) => row?.name === '@deepseek-ai/dsh-mcp-client')
  if (mcpRows.length !== 1) {
    note(`enableMcp=true mounted ${mcpRows.length} mcp-client rows, expected 1`)
  } else if (mcpRows.some((row) => row.config?.serverName !== 'bigbear' || row.config?.transport !== 'stdio')) {
    note('mcp-client row config is not bigbear/stdio')
  }
}

const expectedIds = ['bigbear-test']
if (registered.length !== expectedIds.length) {
  note(`registered ${registered.length} presets, expected ${expectedIds.length}`)
}
const openers = {
  'bigbear-test': '测试模式总控智能体',
}
for (const id of expectedIds) {
  const preset = registered.find((definition) => definition.id === id)
  if (preset === undefined) {
    note(`preset "${id}" did not register`)
    continue
  }
  if (typeof preset.name !== 'string' || preset.name === '') note(`preset "${id}" has no display name`)
  if (typeof preset.description !== 'string' || preset.description === '') note(`preset "${id}" has no description`)
  const plugins = Array.isArray(preset.plugins) ? preset.plugins : []
  const personaRow = plugins.find((row) => row?.name === '@deepseek-ai/dsh-persona')
  if (personaRow === undefined) {
    note(`preset "${id}" mounts no persona row`)
  } else {
    const prefix = personaRow.config?.prefix
    if (typeof prefix !== 'string' || prefix.trim() === '') {
      note(`preset "${id}" persona prefix is empty`)
    } else {
      if (prefix.includes('{{BIGBEAR_SKILL_DIR}}')) {
        note(`preset "${id}" persona still contains the {{BIGBEAR_SKILL_DIR}} placeholder`)
      }
      const opener = openers[id]
      if (opener !== undefined && !prefix.includes(opener)) {
        note(`preset "${id}" persona lost its opening identity line: expected to contain ${JSON.stringify(opener)}`)
      }
    }
  }
  const skillRow = plugins.find((row) => row?.name === '@deepseek-ai/dsh-skill-filesystem')
  if (skillRow === undefined) {
    note(`preset "${id}" mounts no skill-filesystem row`)
  } else {
    const dirs = skillRow.config?.customSkillDirs
    if (!Array.isArray(dirs) || dirs.length !== 1 || typeof dirs[0] !== 'string' || dirs[0] === '') {
      note(`preset "${id}" skill row customSkillDirs is not one concrete directory`)
    } else if (!dirs[0].replaceAll('\\', '/').replace(/\/+$/, '').endsWith('bigbear-toolkit/.claude/skills')) {
      note(`preset "${id}" skill dir does not point at bigbear-toolkit/.claude/skills: ${dirs[0]}`)
    }
  }
  if (typeof mod.entryListProblem === 'function') {
    const problem = mod.entryListProblem(plugins, `preset ${id}`)
    if (problem !== undefined) note(`preset "${id}" entry list invalid: ${problem}`)
  }
}

if (shellEnvContributors.length !== 1) {
  note(`registered ${shellEnvContributors.length} shellEnv contributors, expected 1`)
} else if (shellEnvContributors[0].name !== 'bigbear-agents') {
  note(`shellEnv contributor name is ${JSON.stringify(shellEnvContributors[0].name)}, expected "bigbear-agents"`)
}

// 宿主工具三件套：恰好注册三次，契约字段齐全（动作枚举 + execute 可调）。
const EXPECTED_TOOLS = ['bigbear_ledger', 'bigbear_browser', 'bigbear_runner']
if (registeredTools.length !== EXPECTED_TOOLS.length) {
  note(`registered ${registeredTools.length} tools, expected ${EXPECTED_TOOLS.length}`)
}
const toolNames = registeredTools.map((tool) => tool?.name)
for (const expectedName of EXPECTED_TOOLS) {
  const tool = registeredTools.find((candidate) => candidate?.name === expectedName)
  if (!tool) {
    note(`tool ${expectedName} not registered (got ${JSON.stringify(toolNames)})`)
    continue
  }
  const enumValues = tool?.parameters?.properties?.action?.enum
  if (!Array.isArray(enumValues) || enumValues.length === 0) {
    note(`tool ${expectedName} parameters lack the action enum`)
  }
  if (typeof tool?.execute !== 'function') note(`tool ${expectedName} has no execute()`)
  if (typeof tool?.presentCall !== 'function') note(`tool ${expectedName} has no presentCall()`)
}

// tools-only 降级：无 agentPresets 的宿主（acp profile）应只注册工具、不抛错。
try {
  const toolsOnly = []
  const bareCtx = {
    effect() {},
    tools: { register(definition) { toolsOnly.push(definition); return () => {} } },
  }
  await mod.apply(bareCtx, {})
  const toolsOnlyNames = toolsOnly.map((tool) => tool?.name)
  const missing = EXPECTED_TOOLS.filter((name) => !toolsOnlyNames.includes(name))
  if (missing.length > 0) {
    note(`tools-only apply registered ${toolsOnly.length} tool(s), missing ${missing.join(', ')}`)
  }
} catch (error) {
  note(`tools-only apply threw: ${error?.stack ?? error}`)
}

if (problems.length > 0) {
  console.error(`verify: ${problems.length} problem(s):`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log(`verify: ok — ${registered.length} presets registered (${registered.map((d) => d.id).join(', ')})`)
