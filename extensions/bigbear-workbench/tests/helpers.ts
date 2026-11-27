/** Shared fixture helpers for the workbench tests. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface TempDir {
  readonly root: string
  path(...segments: string[]): string
  write(path: string, content: string): string
  mkdir(path: string): string
  dispose(): void
}

/** One throwaway directory per test; content is always fixture data. */
export function tempDir(): TempDir {
  const root = mkdtempSync(join(tmpdir(), 'bigbear-workbench-'))
  return {
    root,
    path: (...segments) => join(root, ...segments),
    write(path, content) {
      const file = join(root, path)
      mkdirSync(file.replace(/[/\\][^/\\]+$/, ''), { recursive: true })
      writeFileSync(file, content, 'utf-8')
      return file
    },
    mkdir(path) {
      mkdirSync(join(root, path), { recursive: true })
      return join(root, path)
    },
    dispose() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** The web pipeline definition mirrored from the toolkit's pipelines/web.json.
 * `prefix` places the files under a nested skill-directory layout when needed. */
export function writeWebPipeline(dir: TempDir, prefix = 'pipelines'): void {
  dir.write(`${prefix}/web.json`, JSON.stringify({
    chain: 'web',
    title: 'Web UI 自动化链路',
    steps: [
      { id: 'record', name: '页面采集', gates: [{ type: 'any', patterns: ['AI-信息采集/**/json/*.json'] }] },
      { id: 'testpoint', name: '测试点分析', gates: [{ type: 'artifact', pattern: 'AI-测试点分析/**/*.md' }] },
      { id: 'case', name: '测试用例', gates: [{ type: 'artifact', pattern: 'AI-测试用例/**/*.md' }] },
    ],
  }))
  dir.write(`${prefix}/api.json`, JSON.stringify({
    chain: 'api',
    title: 'API 自动化链路',
    steps: [{ id: 'record', name: '接口录制', gates: [{ type: 'any', patterns: ['raw*.json'] }] }],
  }))
}
