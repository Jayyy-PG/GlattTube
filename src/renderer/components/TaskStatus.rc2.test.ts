// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@/stores/tasks', async original => ({ ...await original<typeof import('@/stores/tasks')>(), connectTasks: () => () => {} }))
import { TaskStatus } from './TaskStatus'
import { useTasks } from '@/stores/tasks'
import { emptyTaskCounts, type BackgroundTask } from '@shared/tasks'
afterEach(() => vi.restoreAllMocks())
it('uses a compact task control and opens the actual watcher issue without losing its offline details', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const watcher: BackgroundTask = { id:'watcher-1',profileId:'A',revision:1,kind:'watcher',state:'failed',phase:'initializingWatcher',startedAt:0,updatedAt:0,cancellable:false,cancelRequested:false,knownTotal:null,counts:emptyTaskCounts(),
    watcher:{mode:'live',registration:'failed',reconciliation:'degraded',retriesExhausted:true},issues:[{kind:'offline',code:'ENOENT',count:1,message:'Ordner nicht erreichbar.',action:'Laufwerk verbinden.',detail:'E:\\AUDIO'}] }
  useTasks.setState({ snapshot:{sessionId:'fixture',sequence:1,context:{__profile:'A',__generation:0},tasks:[watcher],offset:0,total:1,summary:{label:'Ordnerüberwachung eingeschränkt',active:0,busy:false,attention:1,rescanning:false}} })
  const host=document.createElement('div'),root=createRoot(host);document.body.append(host)
  try {
    await act(async()=>root.render(createElement(TaskStatus)))
    const trigger=host.querySelector('[data-task-toggle]') as HTMLElement
    expect(trigger.textContent).not.toContain('Ordnerüberwachung')
    await act(async()=>trigger.click())
    expect(host.querySelector('[data-task-panel]')?.textContent).toContain('ENOENT')
    expect(host.querySelector('[data-task-panel]')?.textContent).toContain('E:\\AUDIO')
    expect(host.querySelector('[data-task-id="watcher-1"] details')?.hasAttribute('open')).toBe(true)
    expect(watcher.state).toBe('failed')
  } finally { await act(async()=>root.unmount());host.remove() }
})
