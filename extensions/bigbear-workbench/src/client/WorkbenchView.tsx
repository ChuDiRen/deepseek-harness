/**
 * The workbench panel: workspace bar, environment health, chain pipeline
 * cards, test-run batches, scheduled automations, and the session's
 * background jobs. All writes are explicit buttons; the poll only reads.
 */
import type { JSX } from 'react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { WorkbenchViewProps } from './contracts.js'
import type { Translate } from './contracts.js'
import type { AutomationClientState, WorkbenchClientState } from './runtime.js'
import type { ChainStepStatus, ChainStepView, ChainView, JobRow, PlanRuns, PlanSummary, RunEntry } from './protocol.js'

const POLL_INTERVAL_MS = 30_000
const POLL_RETRY_MS = 8_000

/** The four workbench pages, in tab order. */
type WorkbenchTab = 'chains' | 'runs' | 'automations' | 'jobs'

const WORKBENCH_TABS: ReadonlyArray<{ id: WorkbenchTab; titleKey: 'chains.title' | 'runs.title' | 'automations.title' | 'jobs.title' }> = [
  { id: 'chains', titleKey: 'chains.title' },
  { id: 'runs', titleKey: 'runs.title' },
  { id: 'automations', titleKey: 'automations.title' },
  { id: 'jobs', titleKey: 'jobs.title' },
]

function useVisibilityLoop(refresh: () => Promise<void>, refreshAutomations: () => Promise<void>): void {
  useEffect(() => {
    const poll = (): void => {
      void refresh().catch(() => undefined)
      void refreshAutomations().catch(() => undefined)
    }
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') poll()
    }, POLL_INTERVAL_MS)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    void refresh().catch(() => undefined)
    void refreshAutomations().catch(() => undefined)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh, refreshAutomations])
}

/** Stable empty rows: uSES compares snapshots by identity, so a fresh `[]` per read would loop forever. */
const EMPTY_ROWS: readonly JobRow[] = []

/**
 * The session's job rows, or — in the global `main` panel (empty session id) —
 * every session's rows. The aggregate caches on the rows record's identity so
 * the uSES snapshot stays referentially stable between store changes.
 */
function useJobsRows(jobs: WorkbenchViewProps['jobs'], sessionId: string): readonly JobRow[] {
  const subscribe = useMemo(() => jobs.state.subscribe.bind(jobs.state), [jobs])
  const getSnapshot = useMemo(() => {
    if (sessionId !== '') return () => jobs.state.getSnapshot().rows[sessionId] ?? EMPTY_ROWS
    let cachedSrc: Readonly<Record<string, readonly JobRow[]>> | null = null
    let cachedRows: readonly JobRow[] = EMPTY_ROWS
    return () => {
      const src = jobs.state.getSnapshot().rows
      if (cachedSrc !== src) {
        cachedSrc = src
        cachedRows = Object.values(src).flat()
      }
      return cachedRows
    }
  }, [jobs, sessionId])
  const rows = useSyncExternalStore(subscribe, getSnapshot)
  useEffect(() => (sessionId === '' ? undefined : jobs.watchRows(sessionId)), [jobs, sessionId])
  return rows
}

function useAutomationState(
  hook: WorkbenchViewProps['useAutomationState'],
): { phase: AutomationClientState['phase']; error: string | undefined; snapshot: AutomationClientState['snapshot'] } {
  const phase = hook(state => state.phase)
  const error = hook(state => state.error)
  const snapshot = hook(state => state.snapshot)
  return { phase, error, snapshot }
}

function formatTime(value: string | undefined): string {
  if (value === undefined || value.trim() === '') return ''
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString()
}

/** Humanized relative time; absolute time stays in the tooltip. */
function formatRelative(value: string | number | undefined, t: Translate): string {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) return ''
  const parsed = typeof value === 'number' ? value : new Date(value).getTime()
  if (Number.isNaN(parsed)) return typeof value === 'string' ? value : ''
  const diffMinutes = Math.round((parsed - Date.now()) / 60_000)
  const future = diffMinutes > 0
  const minutes = Math.abs(diffMinutes)
  if (minutes < 1) return t('time.now')
  const hour = 60
  const day = 24 * hour
  if (minutes < hour) return t(future ? 'time.minLater' : 'time.minAgo', { n: minutes })
  if (minutes < day) return t(future ? 'time.hourLater' : 'time.hourAgo', { n: Math.floor(minutes / hour) })
  return t(future ? 'time.dayLater' : 'time.dayAgo', { n: Math.floor(minutes / day) })
}

/** Stepper status glyph: check, cross, spinner ring, or hollow circle. */
function StepIcon({ status }: { status: ChainStepStatus }): JSX.Element {
  if (status === 'done') {
    return (
      <span className="dsh-workbench-stepicon done">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M1.5 5.5 4 8 8.5 2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="dsh-workbench-stepicon failed">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M2 2 8 8M8 2 2 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </span>
    )
  }
  return <span className={`dsh-workbench-stepicon ${status}`} />
}

/** Pass/fail proportion bar; the remainder stays transparent for running batches. */
function RunBar({ pass, fail, total }: { pass: number; fail: number; total: number }): JSX.Element | null {
  if (total <= 0) return null
  return (
    <span className="dsh-workbench-runbar" aria-hidden="true">
      <span className="p" style={{ width: `${(pass / total) * 100}%` }} />
      <span className="f" style={{ width: `${(fail / total) * 100}%` }} />
    </span>
  )
}

/** Skeleton cards shown while the first snapshot loads. */
function LoadingSkeleton(): JSX.Element {
  return (
    <div className="dsh-workbench-skeleton" role="status">
      {[0, 1, 2].map(index => (
        <div key={index} className="dsh-workbench-skcard">
          <span className="dsh-workbench-skline tall w60" />
          {[0, 1, 2, 3].map(row => (
            <span key={row} className={`dsh-workbench-skline ${row % 2 === 0 ? 'w80' : 'w60'}`} />
          ))}
        </div>
      ))}
    </div>
  )
}

function WorkspaceBar(props: {
  t: Translate
  workbench: WorkbenchClientState
  onSelect(path: string): void
  onRefresh(): void
}): JSX.Element {
  const { t, workbench, onSelect, onRefresh } = props
  const snapshot = workbench.snapshot
  return (
    <div className="dsh-workbench-toolbar">
      <span className="dsh-workbench-subtitle">{t('workspace.label')}</span>
      <select
        className="dsh-workbench-select"
        value={snapshot?.projectDir ?? ''}
        onChange={event => { void onSelect(event.target.value) }}
      >
        {(snapshot?.workspaces ?? []).length === 0
          ? <option value="">{t('workspace.empty')}</option>
          : snapshot?.workspaces.map(workspace => (
            <option key={workspace.path} value={workspace.path}>{workspace.title}</option>
          ))}
      </select>
      <button type="button" className="dsh-workbench-btn" onClick={onRefresh}>{t('common.refresh')}</button>
      {snapshot?.env !== null && snapshot?.env !== undefined && (
        <span className="dsh-workbench-env">
          <span className={`dsh-workbench-badge ${snapshot.env.venvReady ? 'ok' : 'warn'}`}>
            {snapshot.env.venvReady ? t('env.venvOk') : t('env.venvMissing')}
          </span>
          <span className={`dsh-workbench-badge ${snapshot.env.provisioned ? 'ok' : 'warn'}`}>
            {snapshot.env.provisioned ? t('env.provisioned') : t('env.notProvisioned')}
          </span>
        </span>
      )}
    </div>
  )
}

function EnvActions(props: {
  t: Translate
  env: NonNullable<WorkbenchClientState['snapshot']>['env']
  projectDir: string | null
  busy: boolean
  onBootstrap(): void
}): JSX.Element | null {
  const { t, env, projectDir, busy, onBootstrap } = props
  if (env === null || projectDir === null) return null
  return (
    <button type="button" className="dsh-workbench-btn" disabled={busy || !env.ledgerScript} onClick={onBootstrap}>
      {busy ? t('env.bootstrapStarted') : t('env.bootstrap')}
    </button>
  )
}

/** One-glance header strip: per-chain progress, the latest batch result, and data freshness. */
function OverviewStats({ workbench, t }: { workbench: WorkbenchClientState; t: Translate }): JSX.Element | null {
  const snapshot = workbench.snapshot
  if (snapshot === undefined) return null
  const chains = snapshot.chains.chains.map(chain => {
    const done = chain.steps.filter(step => step.status === 'done').length
    const failed = chain.steps.filter(step => step.status === 'failed').length
    return { chain: chain.chain, done, total: chain.steps.length, failed }
  })
  const batches = snapshot.runs.plans.flatMap(plan => plan.runs)
  const latest = batches.find(run => run.status === 'FINISHED')
  return (
    <div className="dsh-workbench-overview">
      {chains.map(item => (
        <span key={item.chain} className={`dsh-workbench-badge ${item.failed > 0 ? 'bad' : item.done === item.total && item.total > 0 ? 'ok' : ''}`}>
          {item.chain.toUpperCase()} {item.done}/{item.total}
        </span>
      ))}
      {latest !== undefined && (
        <span className="dsh-workbench-badge">
          {t('runs.passFail', { pass: latest.pass, fail: latest.fail, total: latest.total })}
        </span>
      )}
      {workbench.updatedAt !== undefined && (
        <span className="dsh-workbench-step-status" title={formatTime(new Date(workbench.updatedAt).toISOString())}>
          {`${t('overview.updated')} ${formatRelative(workbench.updatedAt, t)}`}
        </span>
      )}
    </div>
  )
}

/** Collapsible per-step detail: note, registered artifacts, and gate types. */
function StepDetail({ step, t }: { step: ChainStepView; t: Translate }): JSX.Element {
  return (
    <div className="dsh-workbench-stepdetail">
      {step.note !== '' && <span><b>note</b> {step.note}</span>}
      <span>
        <b>{t('chains.detailArtifacts')}</b>{' '}
        {step.artifacts.length === 0
          ? t('chains.detailNone')
          : step.artifacts.map(a => <code key={a}>{a}</code>)}
      </span>
      {step.gateTypes.length > 0 && (
        <span><b>{t('chains.detailGates')}</b> {step.gateTypes.join(', ')}</span>
      )}
    </div>
  )
}

function ChainCard(props: {
  t: Translate
  chain: ChainView
  projectDir: string
  busy: boolean
  onResult(message: string): void
  onCheck(projectDir: string, chain: string, step: string): Promise<string>
  onAdvance(projectDir: string, chain: string, step: string, status: 'done' | 'failed'): Promise<string>
}): JSX.Element {
  const { t, chain, projectDir, busy, onResult, onCheck, onAdvance } = props
  const [pending, setPending] = useState<'check' | 'advance' | 'fail' | null>(null)
  const current = chain.steps.find(step => step.id === chain.currentStepId)
  const run = async (kind: 'check' | 'advance' | 'fail'): Promise<void> => {
    if (current === undefined) return
    setPending(kind)
    try {
      if (kind === 'check') onResult(await onCheck(projectDir, chain.chain, current.id))
      else onResult(await onAdvance(projectDir, chain.chain, current.id, kind === 'advance' ? 'done' : 'failed'))
    } catch (error) {
      onResult(`${t('common.error')}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPending(null)
    }
  }
  const [expandedStep, setExpandedStep] = useState<string | null>(null)
  const doneCount = chain.steps.filter(step => step.status === 'done').length
  const failedCount = chain.steps.filter(step => step.status === 'failed').length
  const health = failedCount > 0
    ? { cls: 'bad', label: t('chains.healthBlocked') }
    : doneCount === chain.steps.length && chain.steps.length > 0
      ? { cls: 'ok', label: t('chains.healthDone') }
      : { cls: '', label: t('chains.healthProgress', { done: doneCount, total: chain.steps.length }) }
  return (
    <div className="dsh-workbench-card">
      <div className="dsh-workbench-card-head">
        <div style={{ minWidth: 0 }}>
          <div className="dsh-workbench-card-name">{chain.chain.toUpperCase()} · {chain.title}</div>
          {!chain.initialized && <div className="dsh-workbench-card-sub">{t('chains.uninitialized')}</div>}
        </div>
        <span className={`dsh-workbench-badge ${health.cls}${failedCount === 0 && doneCount < chain.steps.length ? ' live' : ''}`}>{health.label}</span>
      </div>
      <div className="dsh-workbench-steps">
        {chain.steps.map((step, index) => {
          const hasDetail = step.note !== '' || step.artifacts.length > 0
          const expanded = expandedStep === step.id
          return (
            <div key={step.id}>
              <div className={`dsh-workbench-stepr${step.id === chain.currentStepId ? ' current' : ''}`}>
                <div className="dsh-workbench-steprail">
                  <StepIcon status={step.status} />
                  {index < chain.steps.length - 1 && (
                    <span className={`dsh-workbench-connector${step.status === 'done' ? ' done' : ''}`} />
                  )}
                </div>
                <button
                  type="button"
                  className={`dsh-workbench-stepbtn${hasDetail ? ' has-detail' : ''}`}
                  title={hasDetail ? (expanded ? step.name : `${step.name} — ${t('chains.detailHint')}`) : step.note !== '' ? `${step.name} — ${step.note}` : step.name}
                  onClick={() => { if (hasDetail) setExpandedStep(expanded ? null : step.id) }}
                >
                  <span className="dsh-workbench-step-name">{step.name}</span>
                  <span className="dsh-workbench-step-status">{t(`chains.step.${step.status}` as const)}</span>
                </button>
              </div>
              {expanded && <StepDetail step={step} t={t} />}
            </div>
          )
        })}
      </div>
      <div className="dsh-workbench-next">
        {chain.blockers.length > 0 && `${t('chains.blockers')}: ${chain.blockers.join('; ')}`}
        {chain.blockers.length === 0 && (current === undefined ? t('chains.noCurrent') : chain.nextAction)}
      </div>
      <div className="dsh-workbench-actions">
        <button
          type="button"
          className="dsh-workbench-btn"
          disabled={busy || pending !== null || current === undefined}
          onClick={() => { void run('check') }}
        >
          {pending === 'check' ? t('chains.checking') : t('chains.check')}
        </button>
        <button
          type="button"
          className="dsh-workbench-btn primary"
          disabled={busy || pending !== null || current === undefined}
          onClick={() => { void run('advance') }}
        >
          {pending === 'advance' ? t('chains.advancing') : t('chains.advance')}
        </button>
        <button
          type="button"
          className="dsh-workbench-btn danger"
          disabled={busy || pending !== null || current === undefined}
          onClick={() => { void run('fail') }}
        >
          {pending === 'fail' ? t('chains.advancing') : t('chains.failStep')}
        </button>
      </div>
    </div>
  )
}

function RunRow(props: {
  t: Translate
  run: RunEntry
  projectDir: string
  latest: boolean
  onOpenReport(projectDir: string, path: string): Promise<void>
  onCopy(path: string): void
}): JSX.Element {
  const { t, run, projectDir, latest, onOpenReport, onCopy } = props
  return (
    <tr>
      <td>{run.runLabel}{latest ? ` · ${t('runs.latest')}` : ''}</td>
      <td>
        <span className={`dsh-workbench-badge ${run.status === 'FINISHED' ? 'ok' : 'warn'}${run.status === 'RUNNING' ? ' live' : ''}`}>
          {t(`runs.status.${run.status}` as const)}
        </span>
      </td>
      <td>
        <RunBar pass={run.pass} fail={run.fail} total={run.total} />
        <span title={t('runs.passFail', { pass: run.pass, fail: run.fail, total: run.total })}>
          {run.pass}/{run.total}
        </span>
      </td>
      <td>
        {run.reportHtml !== undefined && (
          <span>
            <a
              className="dsh-workbench-link"
              onClick={() => { void onOpenReport(projectDir, run.reportHtml as string) }}
            >
              {t('runs.report')}
            </a>
            {' · '}
            <a className="dsh-workbench-link" onClick={() => onCopy(run.reportHtml as string)}>{t('common.copy')}</a>
          </span>
        )}
        {run.allureIndex !== undefined && (
          <span>
            {' · '}
            <a
              className="dsh-workbench-link"
              onClick={() => { void onOpenReport(projectDir, run.allureIndex as string) }}
            >
              {t('runs.allure')}
            </a>
          </span>
        )}
        {run.finishedAt !== undefined && (
          <div className="dsh-workbench-step-status" title={formatTime(run.finishedAt)}>
            {formatRelative(run.finishedAt, t)}
          </div>
        )}
      </td>
    </tr>
  )
}

function RunsSection(props: {
  t: Translate
  projectDir: string | null
  plans: readonly PlanSummary[]
  runs: readonly PlanRuns[]
  busy: boolean
  onSubmit(projectDir: string, planId: string): Promise<void>
  onOpenReport(projectDir: string, path: string): Promise<void>
  onResult(message: string): void
}): JSX.Element {
  const { t, projectDir, plans, runs, busy, onSubmit, onOpenReport, onResult } = props
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const planId = selectedPlan ?? plans[0]?.planId ?? null
  const planRuns = runs.find(entry => entry.planId === planId)
  const submit = async (): Promise<void> => {
    if (projectDir === null || planId === null) return
    setSubmitting(true)
    try {
      await onSubmit(projectDir, planId)
      onResult(t('runs.submitted'))
    } catch (error) {
      onResult(`${t('common.error')}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <section className="dsh-workbench-section">
      <div className="dsh-workbench-card-head">
        <span className="dsh-workbench-section-title">{t('runs.title')}</span>
        <div className="dsh-workbench-toolbar">
          <span className="dsh-workbench-subtitle">{t('runs.planLabel')}</span>
          <select
            className="dsh-workbench-select"
            value={planId ?? ''}
            onChange={event => setSelectedPlan(event.target.value)}
          >
            {plans.length === 0 && <option value="">—</option>}
            {plans.map(plan => (
              <option key={plan.planId} value={plan.planId}>{plan.name}</option>
            ))}
          </select>
          <button
            type="button"
            className="dsh-workbench-btn primary"
            disabled={busy || submitting || projectDir === null || planId === null}
            onClick={() => { void submit() }}
          >
            {submitting ? t('runs.submitting') : t('runs.submit')}
          </button>
        </div>
      </div>
      {plans.length === 0 && (
        <div className="dsh-workbench-guide">
          <span className="dsh-workbench-guide-title">{t('runs.noPlansTitle')}</span>
          <ol className="dsh-workbench-guide-steps">
            <li><span className="dsh-workbench-guide-num">1</span>{t('runs.noPlansStep1')}</li>
            <li><span className="dsh-workbench-guide-num">2</span>{t('runs.noPlansStep2')}</li>
          </ol>
        </div>
      )}
      {planRuns === undefined && plans.length > 0 && <div className="dsh-workbench-empty">{t('runs.noRuns')}</div>}
      {planRuns !== undefined && (
        <div className="dsh-workbench-card">
          {planRuns.submit !== undefined && (
            <div className="dsh-workbench-next">
              {t('runs.submitInfo', { time: formatTime(planRuns.submit.startedAt), pid: planRuns.submit.pid })}
            </div>
          )}
          {planRuns.runs.length === 0
            ? <div className="dsh-workbench-empty">{t('runs.noRuns')}</div>
            : (
                <div className="dsh-workbench-tablewrap"><table className="dsh-workbench-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{t('runs.statusLabel')}</th>
                      <th>pytest</th>
                      <th>{t('runs.report')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {planRuns.runs.map((run, index) => (
                      <RunRow
                        key={run.runDir}
                        t={t}
                        run={run}
                        projectDir={projectDir ?? ''}
                        latest={index === 0}
                        onOpenReport={onOpenReport}
                        onCopy={path => {
                          void navigator.clipboard?.writeText(path).then(() => onResult(t('common.copied')))
                        }}
                      />
                    ))}
                  </tbody>
                </table></div>
              )}
        </div>
      )}
    </section>
  )
}

/** Scheduled-run status → badge class + localized label. */
function RunStatusBadge({ status, t }: { status: string; t: Translate }): JSX.Element {
  const table: Readonly<Record<string, { cls: string; key: 'automations.runSucceeded' | 'automations.runFailed' | 'automations.runSkipped' | 'automations.runCancelled' | 'automations.runQueued' | 'automations.runRunning' }>> = {
    succeeded: { cls: 'ok', key: 'automations.runSucceeded' },
    running: { cls: 'warn live', key: 'automations.runRunning' },
    queued: { cls: '', key: 'automations.runQueued' },
    failed: { cls: 'bad', key: 'automations.runFailed' },
    skipped: { cls: 'warn', key: 'automations.runSkipped' },
    cancelled: { cls: 'warn', key: 'automations.runCancelled' },
  }
  const known = table[status]
  return (
    <span className={`dsh-workbench-badge ${known?.cls ?? ''}`}>
      {known === undefined ? status : t(known.key)}
    </span>
  )
}

function AutomationsSection(props: {
  t: Translate
  sessionId: string
  phase: AutomationClientState['phase']
  error: string | undefined
  snapshot: AutomationClientState['snapshot']
  busy: boolean
  onPause(id: string): Promise<void>
  onResume(id: string): Promise<void>
  onRunNow(id: string): Promise<void>
}): JSX.Element {
  const { t, sessionId, phase, error, snapshot, busy, onPause, onResume, onRunNow } = props
  const [pending, setPending] = useState<string | null>(null)
  const act = async (id: string, action: (id: string) => Promise<void>): Promise<void> => {
    setPending(id)
    try {
      await action(id)
    } finally {
      setPending(null)
    }
  }
  return (
    <section className="dsh-workbench-section">
      <span className="dsh-workbench-section-title">{t('automations.title')}</span>
      {phase === 'unavailable' && (
        <div className="dsh-workbench-empty">{sessionId === '' ? t('automations.noSession') : t('automations.unavailable')}</div>
      )}
      {phase === 'error' && <div className="dsh-workbench-error">{error}</div>}
      {snapshot !== undefined && snapshot.automations.length === 0 && (
        <div className="dsh-workbench-empty">{t('automations.empty')}</div>
      )}
      {snapshot !== undefined && snapshot.automations.length > 0 && (
        <div className="dsh-workbench-tablewrap"><table className="dsh-workbench-table">
          <thead>
            <tr>
              <th>{t('automations.name')}</th>
              <th>{t('automations.statusLabel')}</th>
              <th>{t('automations.nextRun')}</th>
              <th>{t('automations.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.automations.map(definition => (
              <tr key={definition.id}>
                <td>
                  {definition.name}
                  <div className="dsh-workbench-step-status">{definition.scheduleSummary}</div>
                </td>
                <td>
                  <span className={`dsh-workbench-badge ${definition.status === 'active' ? 'ok' : 'warn'}`}>
                    {definition.status === 'active' ? t('automations.active') : t('automations.paused')}
                  </span>
                </td>
                <td className="dsh-workbench-step-status" title={formatTime(definition.nextRunAt)}>
                  {definition.nextRunAt !== undefined ? formatRelative(definition.nextRunAt, t) : ''}
                </td>
                <td>
                  <div className="dsh-workbench-actions">
                    <button
                      type="button"
                      className="dsh-workbench-btn"
                      disabled={busy || pending === definition.id}
                      onClick={() => { void act(definition.id, definition.status === 'active'
                        ? async id => { await onPause(id) }
                        : async id => { await onResume(id) }) }}
                    >
                      {definition.status === 'active' ? t('automations.pause') : t('automations.resume')}
                    </button>
                    <button
                      type="button"
                      className="dsh-workbench-btn primary"
                      disabled={busy || pending === definition.id}
                      onClick={() => { void act(definition.id, onRunNow) }}
                    >
                      {t('automations.runNow')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {snapshot !== undefined && snapshot.runs.length > 0 && (
        <>
          <span className="dsh-workbench-subhead">{t('automations.runsTitle')}</span>
          <div className="dsh-workbench-tablewrap"><table className="dsh-workbench-table">
            <thead>
              <tr>
                <th>{t('automations.name')}</th>
                <th>{t('runs.statusLabel')}</th>
                <th>{t('automations.nextRun')}</th>
                <th>{t('runs.report')}</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.runs.map(run => (
                <tr key={run.id}>
                  <td>
                    {run.automationName !== '' ? run.automationName : run.id}
                    {run.summary !== undefined && run.summary !== '' && (
                      <div className="dsh-workbench-step-note" title={run.error ?? run.summary}>{run.summary}</div>
                    )}
                  </td>
                  <td><RunStatusBadge status={run.status} t={t} /></td>
                  <td className="dsh-workbench-step-status">
                    {run.startedAt !== undefined && (
                      <span title={formatTime(run.startedAt)}>{formatRelative(run.startedAt, t)}</span>
                    )}
                    {run.finishedAt !== undefined && (
                      <span title={formatTime(run.finishedAt)}> → {formatRelative(run.finishedAt, t)}</span>
                    )}
                  </td>
                  <td className="dsh-workbench-step-note">
                    {run.error !== undefined && run.error !== '' ? (run.error.length > 60 ? `${run.error.slice(0, 60)}…` : run.error) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
    </section>
  )
}

function JobsSection(props: {
  t: Translate
  rows: readonly JobRow[]
  busy: boolean
  onKill(id: string): Promise<boolean>
}): JSX.Element {
  const { t, rows, busy, onKill } = props
  const [killed, setKilled] = useState<string | null>(null)
  return (
    <section className="dsh-workbench-section">
      <span className="dsh-workbench-section-title">{t('jobs.title')}</span>
      {rows.length === 0 && <div className="dsh-workbench-empty">{t('jobs.empty')}</div>}
      {rows.length > 0 && (
        <div className="dsh-workbench-tablewrap"><table className="dsh-workbench-table">
          <tbody>
            {rows.map(row => (
              <tr key={row.id}>
                <td>
                  {row.label !== '' ? row.label : row.id}
                  <div className="dsh-workbench-step-status">{row.kind} · {row.status}</div>
                </td>
                <td className="dsh-workbench-step-status">
                  {/^(\d+(\.\d+)?)\s*%?$/.test(row.progress ?? '') ? (
                    <>
                      <span className="dsh-workbench-jobbar" aria-hidden="true">
                        <span style={{ width: `${Math.min(100, Math.max(0, Number.parseFloat((row.progress ?? '0').replace('%', ''))))}%` }} />
                      </span>
                      {row.progress}
                    </>
                  ) : (row.progress !== undefined ? `${t('jobs.progress')}: ${row.progress}` : (row.detail ?? ''))}
                </td>
                <td>
                  <button
                    type="button"
                    className="dsh-workbench-btn danger"
                    disabled={busy || killed === row.id}
                    onClick={() => {
                      void onKill(row.id).then(ok => { if (ok) setKilled(row.id) })
                    }}
                  >
                    {killed === row.id ? t('jobs.killed') : t('jobs.kill')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  )
}

/** The conversation.view tab body. */
export function WorkbenchView(props: WorkbenchViewProps): JSX.Element {
  const { t, useWorkbenchState } = props
  const phase = useWorkbenchState(state => state.phase)
  const workbench = useWorkbenchState(state => state) as WorkbenchClientState
  const automation = useAutomationState(props.useAutomationState)
  const jobRows = useJobsRows(props.jobs, props.sessionId)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [bootstrapping, setBootstrapping] = useState(false)
  const [killBusy, setKillBusy] = useState(false)
  const [reportFrame, setReportFrame] = useState<{ title: string; html: string } | null>(null)
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('chains')
  const busy = phase === 'loading'
  const projectDir = workbench.snapshot?.projectDir ?? null

  useVisibilityLoop(props.refresh, props.refreshAutomations)

  const bootstrap = async (): Promise<void> => {
    if (projectDir === null) return
    setBootstrapping(true)
    try {
      await props.bootstrapEnv(projectDir)
      setActionMessage(t('env.bootstrapStarted'))
    } catch (error) {
      setActionMessage(`${t('common.error')}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBootstrapping(false)
    }
  }

  // Reports render in a panel-owned overlay: popup-based opening is blocked
  // by embedded-browser hosts and popup blockers.
  const openReportFrame = async (dir: string, path: string): Promise<void> => {
    try {
      const { html } = await props.readReport(dir, path)
      const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim()
        || path.split(/[\\/]/).at(-1)
        || path
      setReportFrame({ title, html })
    } catch (error) {
      setActionMessage(`${t('common.error')}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="dsh-workbench-root">
      {reportFrame !== null && (
        <div className="dsh-workbench-report-overlay">
          <div className="dsh-workbench-report-bar">
            <span className="dsh-workbench-report-title">{reportFrame.title}</span>
            <button type="button" className="dsh-workbench-btn" onClick={() => { setReportFrame(null) }}>{t('common.close')}</button>
          </div>
          <iframe className="dsh-workbench-report-frame" title={reportFrame.title} srcDoc={reportFrame.html} />
        </div>
      )}
      <div className="dsh-workbench-header">
        <div>
          <div className="dsh-workbench-title">{t('header.title')}</div>
          <div className="dsh-workbench-subtitle">{t('header.subtitle')}</div>
        </div>
        <div className="dsh-workbench-toolbar">
          <WorkspaceBar
            t={t}
            workbench={workbench}
            onSelect={path => { void props.selectWorkspace(path) }}
            onRefresh={() => {
              void props.refresh().catch(() => undefined)
              void props.refreshAutomations().catch(() => undefined)
            }}
          />
          <EnvActions
            t={t}
            env={workbench.snapshot?.env ?? null}
            projectDir={projectDir}
            busy={bootstrapping}
            onBootstrap={() => { void bootstrap() }}
          />
        </div>
      </div>
      <OverviewStats workbench={workbench} t={t} />
      {actionMessage !== null && <div className="dsh-workbench-message">{actionMessage}</div>}
      {phase === 'error' && workbench.error !== undefined && (
        <div className="dsh-workbench-error">{workbench.error}</div>
      )}
      <div className="dsh-workbench-tabs" role="tablist">
        {WORKBENCH_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`dsh-workbench-tab${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => { setActiveTab(tab.id) }}
          >
            {t(tab.titleKey)}
          </button>
        ))}
      </div>
      {phase === 'idle' || (phase === 'loading' && workbench.snapshot === undefined) ? (
        <LoadingSkeleton />
      ) : activeTab === 'chains' ? (
        <section className="dsh-workbench-section">
          {projectDir === null && <div className="dsh-workbench-empty">{t('workspace.empty')}</div>}
          {projectDir !== null && (
            <div className="dsh-workbench-grid">
              {(workbench.snapshot?.chains.chains ?? []).map(chain => (
                <ChainCard
                  key={chain.chain}
                  t={t}
                  chain={chain}
                  projectDir={projectDir}
                  busy={busy}
                  onResult={setActionMessage}
                  onCheck={props.checkChain}
                  onAdvance={props.advanceChain}
                />
              ))}
            </div>
          )}
        </section>
      ) : activeTab === 'runs' ? (
        <RunsSection
          t={t}
          projectDir={projectDir}
          plans={workbench.snapshot?.plans ?? []}
          runs={workbench.snapshot?.runs.plans ?? []}
          busy={busy}
          onSubmit={props.submitRun}
          onOpenReport={openReportFrame}
          onResult={setActionMessage}
        />
      ) : activeTab === 'automations' ? (
        <AutomationsSection
          t={t}
          sessionId={props.sessionId}
          phase={automation.phase}
          error={automation.error}
          snapshot={automation.snapshot}
          busy={busy}
          onPause={async id => { await props.mutateAutomation(id, 'pause') }}
          onResume={async id => { await props.mutateAutomation(id, 'resume') }}
          onRunNow={async id => { await props.runNow(id) }}
        />
      ) : (
        <JobsSection
          t={t}
          rows={jobRows}
          busy={killBusy}
          onKill={async id => {
            setKillBusy(true)
            try {
              return await props.jobs.kill(props.sessionId, id).then(result => result.ok === true)
            } finally {
              setKillBusy(false)
            }
          }}
        />
      )}
    </div>
  )
}
