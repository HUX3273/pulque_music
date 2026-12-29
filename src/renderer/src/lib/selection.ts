import type { Track } from '@shared/types'

export function trackSelectKey(track: Pick<Track, 'source' | 'id'>): string {
  return `${track.source}:${track.id}`
}

export function toggleKey(set: Set<string>, key: string, selected: boolean): Set<string> {
  const next = new Set(set)
  if (selected) next.add(key)
  else next.delete(key)
  return next
}

export function selectAllKeys(items: Track[], selected: boolean): Set<string> {
  return selected ? new Set(items.map((t) => trackSelectKey(t))) : new Set()
}
