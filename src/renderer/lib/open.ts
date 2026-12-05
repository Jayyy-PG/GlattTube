import type { MediaItem } from '@shared/types'
import { usePlayer } from '@/stores/player'
import { useAudio } from '@/stores/audio'

/** Open a media item appropriately: video/image → overlay queue, sound → audio bar. */
export function openMedia(item: MediaItem, queue: MediaItem[], cloud = false): void {
  if (item.type === 'sound') {
    const sounds = queue.filter((i) => i.type === 'sound')
    const sidx = sounds.findIndex((i) => i.id === item.id)
    useAudio.getState().playList(sounds, sidx >= 0 ? sidx : 0)
    return
  }
  const idx = queue.findIndex((i) => i.id === item.id)
  usePlayer.getState().openMedia(queue, idx >= 0 ? idx : 0, { cloud })
}
