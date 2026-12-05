/**
 * Convert a Windows/POSIX absolute path to a file:// URL usable in <img>/<video>.
 * Handles mapped drives (Z:\…) and UNC network paths (\\server\share\…).
 */
import { mediaResourceUrl } from '../../shared/mediaUrl'
export function fileUrl(path: string): string { return mediaResourceUrl(path) }

/**
 * fileUrl with a cache-busting version tag. Electron's file loader ignores the
 * query when resolving the path, but Chromium keys its media/image cache on the
 * full URL — so changing `ver` forces a fresh read after an in-place edit.
 */
export function fileUrlBust(path: string, ver: number | string): string {
  return `${fileUrl(path)}?v=${encodeURIComponent(ver)}`
}
