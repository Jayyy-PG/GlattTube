export { checkForUpdates as checkUpdates } from './autoupdate'

/** True if version a is strictly newer than b (numeric semver compare). */
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d > 0) return true
    if (d < 0) return false
  }
  return false
}
