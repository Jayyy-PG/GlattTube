export const APP_ORIGIN = 'glatt-app://bundle'
export const APP_ENTRY = APP_ORIGIN + '/index.html'
export function mediaResourceUrl(path: string): string {
  return 'glatt-media://local/' + encodeURIComponent(path)
}
