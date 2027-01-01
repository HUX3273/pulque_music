import { useEffect, useMemo, useRef, useState } from 'react'
import type { LyricCandidate, LyricOverride, Track } from '@shared/types'
import { Check, CloudDownload, FileText, MicVocal, RefreshCw, X } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { favoriteKey } from '@/lib/localSync'
import { collectLyricCandidates } from '@/lib/lyricMatch'
import { parseLyrics } from '@/lib/lrc'
import { formatDuration } from '@/lib/utils'
import { QqLoading } from './QqLoading'

function previewLines(lyric: string, tlyric: string, track: Track): string[] {
  try {
    const parsed = parseLyrics(lyric || '', tlyric || '', track)
    const lines = parsed.lines
      .map((line) => line.text.trim())
      .filter((line) => line && !/^(作词|作曲|编曲|制作人|混音|母带|词|曲|OP|SP|出品|监制|录音|吉他|贝斯|鼓|和声|统筹|发行|策划|营销|封面|文案)\s*[:：]/.test(line))
      .slice(0, 3)
    if (lines.length) return lines
  } catch {
    // fall through to raw text preview
  }
  return (lyric || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter((line) => line && !/^(作词|作曲|编曲|制作人|混音|母带|词|曲|OP|SP|出品|监制|录音|吉他|贝斯|鼓|和声|统筹|发行|策划|营销|封面|文案)\s*[:：]/.test(line))
    .slice(0, 3)
}

function channelClass(channel: string): string {
  if (channel === 'current') return 'current'
  if (channel === 'local') return 'local'
  if (channel === 'lrclib') return 'lrclib'
  if (channel === 'netease') return 'netease'
  if (channel === 'musicfree') return 'musicfree'
  return 'other'
}

export function LyricMatchSheet() {
  const track = useAppStore((s) => s.lyricMatchTrack)
  const close = useAppStore((s) => s.closeLyricMatch)
  const overrides = useLibraryStore((s) => s.lyricOverrides)
  const [candidates, setCandidates] = useState<LyricCandidate[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const runIdRef = useRef(0)
  const trackKey = track ? `${track.source}:${track.id}` : ''
  const override = track ? overrides?.[favoriteKey(track)] : undefined

  const runSearch = (target: typeof track) => {
    if (!target) return
    const runId = ++runIdRef.current
    setLoading(true)
    setCandidates([])
    collectLyricCandidates(target, (list) => {
      if (runIdRef.current !== runId) return
      setCandidates(list)
    })
      .then((list) => {
        if (runIdRef.current !== runId) return
        setCandidates(list)
      })
      .catch(() => undefined)
      .finally(() => {
        if (runIdRef.current !== runId) return
        setLoading(false)
      })
  }

  useEffect(() => {
    if (!track) return
    setSelectedId('')
    runSearch(track)
    return () => {
      runIdRef.current++
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey])

  useEffect(() => {
    if (!track) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [track, close])

  useEffect(() => {
    if (!candidates.length) return
    setSelectedId((prev) => {
      if (prev && candidates.some((c) => c.id === prev)) return prev
      if (override?.candidateId && candidates.some((c) => c.id === override.candidateId)) return override.candidateId
      return candidates[0].id
    })
  }, [candidates, override?.candidateId])

  const selected = useMemo(() => candidates.find((c) => c.id === selectedId) || null, [candidates, selectedId])
  if (!track) return null

  const applySelected = () => {
    if (!selected) return
    const next: LyricOverride = {
      candidateId: selected.id,
      channel: selected.channel,
      sourceLabel: selected.sourceLabel,
      title: selected.title,
      artist: selected.artist,
      album: selected.album,
      lyric: selected.lyric,
      tlyric: selected.tlyric || '',
      updatedAt: Date.now()
    }
    useLibraryStore.getState().setLyricOverride(track, next)
    useLyricsStore.getState().applyOverride(track, next)
    toast.success('已应用歌词', `${selected.sourceLabel} · 已保存并随云同步`)
    close()
  }

  const artistText = (track.artist || []).join(' / ') || '未知歌手'

  return (
    <div
      className="lyric-match-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="lyric-match-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="lyric-match-grabber" />
        <div className="lyric-match-head">
          <div className="lyric-match-head-text">
            <h3>匹配歌词</h3>
            <p>{track.name} · {artistText}</p>
          </div>
          <button type="button" className="lyric-match-close" onClick={close} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <div className="lyric-match-hint">
          <CloudDownload size={15} />
          <span>从当前音源、本地 LRC、LRCLIB、网易云与 MusicFree 多渠道搜索；选择后会固定保存，并随云同步到其他设备。</span>
        </div>
        <div className="lyric-match-list">
          {loading && candidates.length === 0 && (
            <div className="lyric-match-empty">
              <QqLoading label="正在多渠道搜索歌词…" />
              <span>正在同时查询当前音源、LRCLIB、网易云与 MusicFree</span>
            </div>
          )}
          {!loading && candidates.length === 0 && (
            <div className="lyric-match-empty">
              <MicVocal size={28} />
              <strong>没有找到可用歌词</strong>
              <span>可以检查网络后重新搜索，或尝试在 MusicFree 音源中搜索该歌曲</span>
            </div>
          )}
          {candidates.map((candidate) => {
            const active = candidate.id === selectedId
            const applied = override?.candidateId === candidate.id
            const lines = previewLines(candidate.lyric, candidate.tlyric || '', track)
            return (
              <button
                key={candidate.id}
                type="button"
                className={`lyric-match-card${active ? ' active' : ''}`}
                onClick={() => setSelectedId(candidate.id)}
              >
                <div className="lyric-match-card-top">
                  <span className={`lyric-match-channel ${channelClass(candidate.channel)}`}>{candidate.sourceLabel}</span>
                  <span className={`lyric-match-type${candidate.synced ? ' synced' : ''}`}>
                    {candidate.synced ? <FileText size={12} /> : null}
                    {candidate.synced ? '逐行歌词' : '纯文本'}
                  </span>
                  {applied && <span className="lyric-match-current">当前使用</span>}
                  <span className={`lyric-match-radio${active ? ' on' : ''}`}>{active ? <Check size={14} /> : null}</span>
                </div>
                <div className="lyric-match-title">{candidate.title}</div>
                <div className="lyric-match-meta">
                  {candidate.artist || '未知歌手'}
                  {candidate.album ? ` · ${candidate.album}` : ''}
                  {candidate.duration ? ` · ${formatDuration(candidate.duration)}` : ''}
                </div>
                <div className="lyric-match-preview">
                  {lines.length ? lines.map((line, i) => <span key={i}>{line}</span>) : <em>暂无预览</em>}
                </div>
              </button>
            )
          })}
          {loading && candidates.length > 0 && (
            <div className="lyric-match-more">
              <QqLoading compact label="仍在搜索更多渠道…" />
            </div>
          )}
        </div>
        <div className="lyric-match-footer">
          <button type="button" className="lyric-match-btn" onClick={() => runSearch(track)} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'lyric-match-spin' : ''} />
            重新搜索
          </button>
          <button type="button" className="lyric-match-btn primary" onClick={applySelected} disabled={!selected}>
            <Check size={16} />
            使用这首歌词
          </button>
        </div>
      </div>
    </div>
  )
}
