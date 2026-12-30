import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ClipboardCopy, ExternalLink, Loader2, RefreshCw, Share2 } from 'lucide-react'
import type { Track, UserPlaylist } from '@shared/types'
import { Modal } from './Modal'
import { safeError } from '@/lib/utils'
import { shareText } from '@/lib/share'
import { toast } from '@/store/toast'

type TargetPlatform = 'netease' | 'qq'

interface PlatformMatch {
  id: string
  title: string
  artist: string
  duration?: number
}

interface ResolvedEntry {
  track: Track
  url: string
  matchedTitle?: string
  matchedArtist?: string
}

const matchCache = new Map<string, PlatformMatch | null>()

function normText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[\s\-_/·.,，。!?！？()（）\[\]【】'"“”‘’]/g, '')
}

function artistTokens(input: string | string[]): string[] {
  const raw = Array.isArray(input) ? input.join(' / ') : String(input || '')
  return raw
    .split(/\s*[/,&、;；]\s*/)
    .map(normText)
    .filter(Boolean)
}

function parseDirectPlatform(track: Track, platform: TargetPlatform): string {
  if (platform === 'netease') {
    if (track.source === 'netease' && /^\d+$/.test(track.id)) return track.id
    if (track.online?.source === 'netease' && /^\d+$/.test(track.online.id)) return track.online.id
    if (/网易|netease/i.test(track.mfPlatform || '') && track.mfId && /^\d+$/.test(track.mfId)) return track.mfId
    return ''
  }
  if (/qq|腾讯/i.test(track.mfPlatform || '') && track.mfId) return track.mfId
  return ''
}

function platformUrl(platform: TargetPlatform, id: string): string {
  return platform === 'netease'
    ? `https://music.163.com/song?id=${encodeURIComponent(id)}`
    : `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(id)}`
}

function candidateId(track: Track, platform: TargetPlatform): string {
  const direct = parseDirectPlatform(track, platform)
  if (direct) return direct
  if (platform === 'netease') {
    return track.source === 'netease' && /^\d+$/.test(track.id) ? track.id : ''
  }
  if (track.source === 'musicfree' && /qq|腾讯/i.test(track.mfPlatform || '') && track.mfId) return track.mfId
  return ''
}

function remapCandidateToPlatform(track: Track, platform: TargetPlatform): PlatformMatch | null {
  const id = candidateId(track, platform)
  if (!id) return null
  return {
    id,
    title: track.name,
    artist: track.artist.join(' / '),
    duration: track.duration
  }
}

function scoreMatch(track: Track, cand: PlatformMatch): number {
  const targetName = normText(track.name)
  const candName = normText(cand.title)
  if (!targetName || !candName) return -1
  let score = 0
  if (targetName === candName) score += 8
  else if (targetName.includes(candName) || candName.includes(targetName)) score += 4
  else return -1
  const targetArtists = artistTokens(track.artist)
  const candArtists = artistTokens(cand.artist)
  if (targetArtists.some((a) => candArtists.includes(a))) score += 5
  else if (targetArtists.some((a) => candArtists.some((b) => b.includes(a) || a.includes(b)))) score += 2
  const td = Number(track.duration || 0)
  const cd = Number(cand.duration || 0)
  if (td > 0 && cd > 0) {
    const diff = Math.abs(td - cd)
    if (diff <= 2) score += 3
    else if (diff <= 6) score += 1
  }
  return score
}

async function resolveTrack(track: Track, platform: TargetPlatform, signal: { cancelled: boolean }): Promise<ResolvedEntry> {
  const direct = remapCandidateToPlatform(track, platform)
  if (direct) {
    return {
      track,
      url: platformUrl(platform, direct.id),
      matchedTitle: direct.title,
      matchedArtist: direct.artist
    }
  }
  const cacheKey = `${platform}|${normText(track.name)}|${artistTokens(track.artist).join(',')}`
  let cached: PlatformMatch | null | undefined = matchCache.get(cacheKey)
  if (cached === undefined) {
    const query = `${track.name} ${track.artist.join(' ')}`.trim()
    try {
      const api = window.pulque.api as any
      const res = platform === 'netease'
        ? await api.search(query, 'netease', 1, 8)
        : await api.search(query, 'musicfree', 1, 20)
      const items: Track[] = Array.isArray(res?.items) ? res.items : []
      const candidates: PlatformMatch[] = []
      for (const item of items) {
        if (platform === 'qq' && !/qq|腾讯/i.test(item.mfPlatform || '')) continue
        const m = remapCandidateToPlatform(item, platform)
        if (m) candidates.push(m)
      }
      let best: PlatformMatch | null = null
      let bestScore = -1
      for (const cand of candidates) {
        const s = scoreMatch(track, cand)
        if (s > bestScore) {
          bestScore = s
          best = cand
        }
      }
      cached = bestScore >= 5 ? best : null
    } catch {
      cached = null
    }
    matchCache.set(cacheKey, cached)
    if (signal.cancelled) return { track, url: '' }
  }
  if (!cached) return { track, url: '' }
  return {
    track,
    url: platformUrl(platform, cached.id),
    matchedTitle: cached.title,
    matchedArtist: cached.artist
  }
}

function buildShareText(playlist: UserPlaylist, platform: TargetPlatform, entries: ResolvedEntry[]): string {
  const label = platform === 'netease' ? '网易云音乐' : 'QQ 音乐'
  const lines: string[] = [
    `🎵 ${playlist.name} · ${label}歌单分享（共 ${entries.length} 首）`,
    `由 PQ 音乐生成 · 点击链接可在${label}打开对应歌曲`,
    ''
  ]
  entries.forEach((entry, idx) => {
    const t = entry.track
    const artist = t.artist.join(' / ') || '未知歌手'
    if (entry.url) lines.push(`${idx + 1}. ${t.name} - ${artist}\n${entry.url}`)
    else lines.push(`${idx + 1}. ${t.name} - ${artist}（未匹配到${label}版本）`)
  })
  return lines.join('\n')
}

export function PlaylistPlatformShareModal({
  playlist,
  open,
  onClose
}: {
  playlist: UserPlaylist | null
  open: boolean
  onClose: () => void
}) {
  const [platform, setPlatform] = useState<TargetPlatform>('netease')
  const [generating, setGenerating] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [entries, setEntries] = useState<ResolvedEntry[] | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const runRef = useRef(0)

  useEffect(() => {
    if (!open) {
      runRef.current += 1
      setGenerating(false)
      setEntries(null)
      setError('')
      setProgress({ done: 0, total: 0 })
      setCopied(false)
      return
    }
    setPlatform('netease')
    setEntries(null)
    setError('')
    setCopied(false)
  }, [open, playlist?.id])

  const shareTextValue = useMemo(
    () => (playlist && entries ? buildShareText(playlist, platform, entries) : ''),
    [playlist, platform, entries]
  )
  const matchedCount = useMemo(() => (entries || []).filter((e) => Boolean(e.url)).length, [entries])
  const total = playlist?.tracks.length || 0

  const generate = async (nextPlatform: TargetPlatform) => {
    if (!playlist || generating) return
    if (!playlist.tracks.length) {
      setError('歌单暂无歌曲')
      return
    }
    const runId = ++runRef.current
    const signal = { cancelled: false }
    setPlatform(nextPlatform)
    setGenerating(true)
    setError('')
    setEntries(null)
    setCopied(false)
    setProgress({ done: 0, total: playlist.tracks.length })
    const results: ResolvedEntry[] = new Array(playlist.tracks.length)
    try {
      const concurrency = 3
      let cursor = 0
      let done = 0
      const worker = async () => {
        while (cursor < playlist.tracks.length) {
          if (runId !== runRef.current) {
            signal.cancelled = true
            return
          }
          const idx = cursor++
          const track = playlist.tracks[idx]
          results[idx] = await resolveTrack(track, nextPlatform, signal)
          done += 1
          if (runId === runRef.current) setProgress({ done, total: playlist.tracks.length })
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, playlist.tracks.length) }, () => worker()))
      if (runId !== runRef.current) return
      setEntries(results)
    } catch (err) {
      if (runId !== runRef.current) return
      setError(safeError(err))
    } finally {
      if (runId === runRef.current) setGenerating(false)
    }
  }

  const handleCopy = async () => {
    if (!shareTextValue) return
    const title = `${playlist?.name || '歌单'} · ${platform === 'netease' ? '网易云音乐' : 'QQ 音乐'}分享`
    const res = await shareText(title, shareTextValue)
    if (res === 'shared') toast.success('已分享歌单链接')
    else if (res === 'copied') {
      setCopied(true)
      toast.success('已复制歌单分享链接', `已匹配 ${matchedCount} / ${total} 首`)
      window.setTimeout(() => setCopied(false), 1800)
    } else {
      toast.error('复制失败', '请长按文本框手动复制')
    }
  }

  const platformLabel = platform === 'netease' ? '网易云音乐' : 'QQ 音乐'

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="转换为平台歌单分享链接"
      subtitle={playlist ? `${playlist.name} · ${total} 首歌曲` : undefined}
      width={560}
      className="playlist-share-modal"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
          {entries ? (
            <button type="button" className="btn btn-primary" onClick={handleCopy} disabled={!shareTextValue}>
              {copied ? <Check size={16} /> : <ClipboardCopy size={16} />}
              {copied ? '已复制' : '复制 / 分享歌单链接'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={generating || !total}
              onClick={() => generate(platform).catch(() => undefined)}
            >
              {generating ? <Loader2 size={16} className="spin" /> : <ExternalLink size={16} />}
              {generating ? `正在匹配 ${progress.done}/${progress.total}` : '开始转换'}
            </button>
          )}
        </>
      }
    >
      <div className="playlist-share-body">
        <div className="playlist-share-tabs" role="tablist" aria-label="选择目标平台">
          <button
            type="button"
            role="tab"
            aria-selected={platform === 'netease'}
            className={`playlist-share-tab${platform === 'netease' ? ' active' : ''}`}
            onClick={() => {
              if (platform === 'netease' && entries) return
              setPlatform('netease')
              setEntries(null)
              setError('')
            }}
            disabled={generating}
          >
            <span className="playlist-share-tab-dot netease" />
            网易云音乐
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={platform === 'qq'}
            className={`playlist-share-tab${platform === 'qq' ? ' active' : ''}`}
            onClick={() => {
              if (platform === 'qq' && entries) return
              setPlatform('qq')
              setEntries(null)
              setError('')
            }}
            disabled={generating}
          >
            <span className="playlist-share-tab-dot qq" />
            QQ 音乐
          </button>
        </div>

        {!entries && !generating && (
          <div className="playlist-share-hint">
            <p>将歌单内的歌曲匹配到{platformLabel}官方曲库，并生成对应的{platformLabel}歌曲分享链接清单；已属于该平台的歌曲会直接复用原链接。</p>
            <div className="playlist-share-tips">
              <span><ExternalLink size={14} />官方歌曲链接</span>
              <span><Share2 size={14} />一键复制 / 系统分享</span>
              <span><RefreshCw size={14} />自动处理本地与跨源歌曲</span>
            </div>
          </div>
        )}

        {generating && (
          <div className="playlist-share-progress">
            <div className="playlist-share-progress-head">
              <span>正在匹配{platformLabel}曲库…</span>
              <em>{progress.done} / {progress.total}</em>
            </div>
            <div className="playlist-share-bar">
              <i style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
            </div>
          </div>
        )}

        {error && <div className="login-error">{error}</div>}

        {entries && (
          <>
            <div className="playlist-share-summary">
              <span className="ok"><Check size={14} />已匹配 {matchedCount} 首</span>
              {matchedCount < total && <span className="miss">{total - matchedCount} 首未匹配，将保留歌名文本</span>}
            </div>
            <textarea className="playlist-share-output" readOnly value={shareTextValue} rows={10} onFocus={(e) => e.currentTarget.select()} />
          </>
        )}
      </div>
    </Modal>
  )
}
