import { describe, expect, it } from 'vitest'
import { addTaskIssue, type TaskIssue } from './tasks'
describe('M2.2 bounded actionable issue groups', () => {
  it('retains exact aggregate counts with a bounded sample and overflow bucket', () => {
    const issues: TaskIssue[] = []
    for (let n = 0; n < 1000; n++) addTaskIssue(issues, 'filesystem', `ERR_${n % 20}`, 'private fixture sample '.repeat(100))
    expect(issues).toHaveLength(9)
    expect(issues.reduce((sum, i) => sum + i.count, 0)).toBe(1000)
    expect(issues.slice(0, 8).every(i => i.count === 50 && i.detail!.length <= 600)).toBe(true)
    expect(issues.at(-1)).toMatchObject({ kind: 'other', count: 600 })
    expect(issues.every(i => i.message && i.action && !i.message.includes('private'))).toBe(true)
  })
  it('distinguishes a missing file from a missing root and an SQLite failure', () => {
    const issues: TaskIssue[] = []
    addTaskIssue(issues, 'filesystem', 'ENOENT', 'fixture', 1, false)
    addTaskIssue(issues, 'filesystem', 'ENOENT', 'fixture', 1, true)
    addTaskIssue(issues, 'database', 'SQLITE_FULL', 'fixture')
    expect(issues.map(i => i.kind)).toEqual(['missingFile', 'offline', 'database'])
  })
})
