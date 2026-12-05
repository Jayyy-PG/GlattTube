import type { MediaItem } from '@shared/types'

/** A profile-bound independent result set. Each load returns at most one 500-row page. */
export interface PaginatedMediaSource {
  offset: number
  totalCount: number
  load: (offset: number) => Promise<MediaItem[]>
  /** Main-confirmed rank/count after a single file mutation. */
  reload?: (offset: number) => Promise<{ items: MediaItem[]; offset: number; totalCount: number }>
}
