/**
 * Preferred legacy ID for a new path (backslashes → slashes, lowercased).
 * Existing rows may retain their ID after an external move. Queries resolve
 * path ownership and collisions before allocation; consumers use the stored ID.
 * Keep this hash compatible with existing databases.
 */
export function mediaId(p: string): string {
  const norm = p.replace(/\\/g, '/').toLowerCase()
  let h = 0
  for (let i = 0; i < norm.length; i++) {
    h = (Math.imul(31, h) + norm.charCodeAt(i)) | 0
  }
  return Math.abs(h).toString(36)
}
