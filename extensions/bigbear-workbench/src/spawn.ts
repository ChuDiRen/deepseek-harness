/**
 * Bounded child-process execution for the toolkit CLIs. Only spawn targets
 * derived from the resolved toolkit paths and the workspace venv interpreter
 * are ever launched; the panel supplies argument values, never executables.
 */

import { spawn } from 'node:child_process'

export interface CommandOutcome {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

const OUTPUT_CAP_BYTES = 1_000_000

/**
 * Run a command to completion with a hard timeout and capped output capture.
 * @param cmd - executable path or command name.
 * @param args - argument vector.
 * @param cwd - working directory for the child.
 * @param timeoutMs - kill deadline for the whole command.
 * @returns collected outcome; a spawn failure surfaces as a non-zero code with stderr text.
 */
export function runCommand(
  cmd: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<CommandOutcome> {
  return new Promise((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, [...args], { cwd, windowsHide: true })
    } catch (error: unknown) {
      resolvePromise({ code: -1, stdout: '', stderr: String(error), timedOut: false })
      return
    }
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ code: child.exitCode ?? -1, stdout, stderr, timedOut })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      // The exit event may not fire promptly on Windows; settle anyway.
      setTimeout(finish, 2_000).unref()
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < OUTPUT_CAP_BYTES) stdout += chunk.toString('utf-8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < OUTPUT_CAP_BYTES) stderr += chunk.toString('utf-8')
    })
    child.on('error', (error: Error) => {
      stderr += `\n${error.message}`
      finish()
    })
    child.on('close', finish)
  })
}

/**
 * Fire-and-forget detached launch for long-running entry points (`--submit`,
 * environment bootstrap). The child outlives the host; callers observe
 * progress through the artifacts those tools write.
 * @param cmd - executable path or command name.
 * @param args - argument vector.
 * @param cwd - working directory for the child.
 * @returns the detached pid, or -1 when the spawn failed.
 */
export function launchDetached(cmd: string, args: readonly string[], cwd: string): number {
  try {
    const child = spawn(cmd, [...args], { cwd, windowsHide: true, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid ?? -1
  } catch {
    return -1
  }
}
