import type { BigIntStats } from 'fs'

/** OS identity with birth time to reject recycled IDs; no filename/content guesses. */
export function physicalIdentity(stat: BigIntStats): string | undefined {
  return stat.dev > 0n && stat.ino > 0n && stat.birthtimeNs > 0n
    ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined
}
