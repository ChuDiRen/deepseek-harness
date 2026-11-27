/**
 * The workbench browser half: registers the localized panel as a session
 * Conversation view tab AND as a global main panel with a sidebar launcher —
 * the same registration pattern as the official task-manager page, so the
 * workbench is reachable without any Session. Scheduled automations are
 * proxied from the `/dsh-automation` channel; background jobs come from the
 * `jobs` client service, so this plugin adds no host transport of its own
 * for those.
 */

import type { ComponentType } from 'react'
import { useSyncExternalStore } from 'react'
import type { ClientContext as WorkbenchClientContext, JobsClient, WorkbenchViewProps } from './contracts.js'
import { NS, en, zh } from './locales.js'
import { WorkbenchPanelIcon } from './panel-icon.js'
import { createAutomationProxy, createWorkbenchRuntime } from './runtime.js'
import { installStyles } from './styles.js'
import { WorkbenchView } from './WorkbenchView.js'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'connection', 'jobs']

/** Global main-panel key and sidebar launcher id (`main` is a keyed seat). */
const PANEL_ID = 'bigbear-workbench'

type Subscribable<T> = {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/**
 * Bind an observable source into a selector hook. Selectors must return
 * stable references (raw fields or cached objects) because the result feeds
 * useSyncExternalStore's identity check.
 */
function makeSelectorHook<T>(source: Subscribable<T>): <Selected>(selector: (value: T) => Selected) => Selected {
  return <Selected>(selector: (value: T) => Selected): Selected =>
    useSyncExternalStore(source.subscribe, () => selector(source.getSnapshot()))
}

/** Mount the workbench surfaces while the host serves the RPC channel.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: WorkbenchClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => installStyles(), 'dsh-bigbear-workbench: styles')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-bigbear-workbench: locale')
  // Inject factories can run more than once while React reconciles; keep one
  // runtime identity per session for the lifetime of this plugin fiber. The
  // global main panel has no session and shares the '' key.
  const runtimes = new Map<string, ReturnType<typeof createWorkbenchRuntime>>()
  const automations = new Map<string, ReturnType<typeof createAutomationProxy>>()
  ctx.effect(() => () => { runtimes.clear(); automations.clear() }, 'dsh-bigbear-workbench: session runtimes')
  const injectProps = (sessionId: string): WorkbenchViewProps => {
    let runtime = runtimes.get(sessionId)
    if (runtime === undefined) {
      runtime = createWorkbenchRuntime(ctx.connection.rpc)
      runtimes.set(sessionId, runtime)
    }
    let automationProxy = automations.get(sessionId)
    if (automationProxy === undefined) {
      automationProxy = createAutomationProxy(ctx.connection.rpc, sessionId)
      automations.set(sessionId, automationProxy)
    }
    const jobs: JobsClient = ctx.jobs
    return {
      sessionId,
      t,
      useWorkbenchState: makeSelectorHook(runtime.source),
      useAutomationState: makeSelectorHook(automationProxy.source),
      refresh: runtime.refresh,
      selectWorkspace: runtime.selectWorkspace,
      checkChain: runtime.checkChain,
      advanceChain: runtime.advanceChain,
      submitRun: runtime.submitRun,
      bootstrapEnv: runtime.bootstrapEnv,
      readReport: runtime.readReport,
      mutateAutomation: automationProxy.mutateAutomation,
      runNow: automationProxy.runNow,
      refreshAutomations: automationProxy.refresh,
      jobs,
    }
  }
  // The session tab renders the selected Conversation view; the sidebar
  // launcher selects the same panel body as a global main panel. Both seats
  // feed the identical props through their inject factories.
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'workbench',
    order: 45,
    locale: NS,
    label: () => t('tab'),
    inject: injectProps,
  }, WorkbenchView as ComponentType<WorkbenchViewProps>))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    label: () => t('tab'),
    inject: () => injectProps(''),
  }, WorkbenchView as ComponentType<WorkbenchViewProps>))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 20,
    locale: NS,
    label: () => t('tab'),
  }, WorkbenchPanelIcon))
}
