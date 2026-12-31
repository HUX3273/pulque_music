import { useEffect, useState } from 'react'
import type { Track } from '@shared/types'

const CACHE_TTL = 5 * 60 * 1000

interface CommentCountEntry {
  count: number
  at: number
}

const cache = new Map<string, CommentCountEntry>()
const inflight = new Map<string, Promise<number>>()

function trackKey(track: Track): string {
  return `${track.source}:${track.id}`
}

function neteaseCommentId(track: Track): string {
  if (track.source === 'netease') return track.id
  if (track.online?.source === 'netease') return track.online.id
  return ''
}

/** 拉取评论总数（与刷歌页使用同一接口与取数逻辑），同曲复用缓存与在途请求，避免播放页/歌词页重复打接口。 */
export function fetchTrackCommentCount(track: Track): Promise<number> {
  const key = trackKey(track)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.count)
  const pending = inflight.get(key)
  if (pending) return pending
  const neteaseId = neteaseCommentId(track)
  if (!neteaseId) {
    cache.set(key, { count: 0, at: Date.now() })
    return Promise.resolve(0)
  }
  const request = Promise.resolve()
    .then(() => window.pulque.api.comments(neteaseId, 1, 0))
    .then((res: any) => Math.max(0, Number(res?.total || 0) || 0))
    .then((count) => {
      cache.set(key, { count, at: Date.now() })
      return count
    })
    .catch(() => 0)
    .finally(() => {
      inflight.delete(key)
    })
  inflight.set(key, request)
  return request
}

export function useTrackCommentCount(track: Track | null | undefined): number | null {
  const [count, setCount] = useState<number | null>(() => {
    if (!track) return null
    const hit = cache.get(trackKey(track))
    return hit ? hit.count : null
  })

  useEffect(() => {
    if (!track) {
      setCount(null)
      return
    }
    let alive = true
    const key = trackKey(track)
    const hit = cache.get(key)
    if (hit) {
      setCount(hit.count)
      if (Date.now() - hit.at < CACHE_TTL) return
    } else {
      setCount(null)
    }
    fetchTrackCommentCount(track).then((value) => {
      if (alive) setCount(value)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.source, track?.id, track?.online?.source, track?.online?.id])

  return count
}
