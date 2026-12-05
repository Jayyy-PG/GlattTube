import { terminalTask, type BackgroundTask } from '@shared/tasks'
export interface TaskTiming { key: string; samples: { at: number; settled: number }[] }
/** File throughput only. Roots and streaming discovery never imply an ETA. */
export function estimateTaskRemaining(task: BackgroundTask, now: number, timing: TaskTiming): number | null {
  const key = `${task.id}:${task.phase}:${task.knownTotal}`
  if (key !== timing.key) { timing.key = key; timing.samples = [] }
  if (terminalTask(task) || task.state !== 'running' || task.cancelRequested || task.phase !== 'importing' || !task.knownTotal || task.counts.filesystemErrors || task.counts.databaseErrors) { timing.samples = []; return null }
  const settled = task.counts.imported + task.counts.updated + task.counts.alreadyPresent + task.counts.skipped
  const last = timing.samples.at(-1)
  if (!last || task.updatedAt - last.at >= 2000) {
    if (last && settled < last.settled) timing.samples = []
    timing.samples.push({ at: task.updatedAt, settled })
    if (timing.samples.length > 5) timing.samples.shift()
  }
  const first = timing.samples[0], latest = timing.samples.at(-1)!
  if (timing.samples.length < 3 || latest.at - first.at < 5000 || latest.settled - first.settled < 10 || now - latest.at > 5000 || settled >= task.knownTotal) return null
  const rates = timing.samples.slice(1).map((sample, i) => (sample.settled - timing.samples[i].settled) / (sample.at - timing.samples[i].at))
  if (Math.min(...rates) <= 0 || Math.max(...rates) / Math.min(...rates) > 2) return null
  return (task.knownTotal - settled) / ((latest.settled - first.settled) / (latest.at - first.at))
}
