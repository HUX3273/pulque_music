import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LyricCandidate, LyricOverride, Track } from '@shared/types'
import { AlertCircle, Check, FileText, Languages, MicVocal, RefreshCw, Sparkles } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { useSettingsStore } from '@/store/settings'
import { useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { findLyricOverride } from '@/lib/lyricOverrides'
import { collectLyricCandidates } from '@/lib/lyricMatch'
import { readLocalLyricResourceDetailed } from '@/lib/localResources'
import { parseLyrics } from '@/lib/lrc'
import {
  countTranslatedLines,
  describeAiTranslateError,
  isLikelyForeignLyric,
  translateLyricToChinese,
  type AiTranslateChannel
} from '@/lib/lyricAiTranslate'
import { useBackLayer } from '@/lib/backLayers'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'
import { formatDuration } from '@/lib/utils'
import { Cover } from './Cover'
import { QqClose } from './QqIcons'
import { QqLoading } from './QqLoading'

const CREDIT_RE =
  /^(作词|作曲|编曲|制作人|混音|母带|词|曲|OP|SP|出品|监制|录音|吉他|贝斯|鼓|和声|统筹|发行|策划|营销|封面|文案)\s*[:：]/

type FilterKey = 'all' | 'translated' | 'original'

const LOCAL_BUILTIN_ID = '__local_builtin_lyric__'

interface PreviewRow {
  text: string
  translation?: string
  isAi?: boolean
}

interface AiState {
  phase: 'loading' | 'done' | 'error'
  tlyric?: string
  translatedCount?: number
  lineCount?: number
  done?: number
  total?: number
  channel?: AiTranslateChannel
  error?: string
}

function channelClass(channel: string): string {
  if (channel === 'current') return 'current'
  if (channel === 'local') return 'local'
  if (channel === 'lrclib') return 'lrclib'
  if (channel === 'netease') return 'netease'
  if (channel === 'musicfree') return 'musicfree'
  return 'other'
}

function looksLikeMetaHeader(line: string): boolean {
  const text = (line || '').trim()
  if (!text || text.length > 60) return false
  if (!/^[^\-–—]{1,40}\s[-–—]\s[^\-–—]{1,40}$/.test(text)) return false
  return !/[,，。.?!！？]/.test(text)
}

function buildPreview(lyric: string, tlyric: string, track: Track, aiTranslated: boolean): PreviewRow[] {
  try {
    const parsed = parseLyrics(lyric || '', tlyric || '', track)
    const rows = parsed.lines
      .map((line, index) => ({
        index,
        text: line.text.trim(),
        translation: line.translation?.trim() || undefined
      }))
      .filter((row) => row.text && !CREDIT_RE.test(row.text))
    const visible = rows.filter((row, rowIndex) => !(rowIndex === 0 && looksLikeMetaHeader(row.text)))
    const lines = (visible.length ? visible : rows).slice(0, 3)
    if (lines.length) {
      return lines.map((row) => ({
        text: row.text,
        translation: row.translation,
        isAi: aiTranslated && Boolean(row.translation)
      }))
    }
  } catch {
    // 解析失败时回退原始文本预览
  }
  const raw = (lyric || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter((line) => line && !CREDIT_RE.test(line))
  const visible = raw.filter((line, index) => !(index === 0 && looksLikeMetaHeader(line)))
  return (visible.length ? visible : raw).slice(0, 3).map((text) => ({ text }))
}

function channelText(channel?: AiTranslateChannel): string {
  if (channel === 'configured') return 'AI 实验室自定义模型'
  if (channel === 'free') return '智能多模型'
  if (channel === 'fallback') return '旧版在线翻译'
  return '已保存译文'
}

export function LyricMatchSheet() {
  const track = useAppStore((s) => s.lyricMatchTrack)
  const close = useAppStore((s) => s.closeLyricMatch)
  const overrides = useLibraryStore((s) => s.lyricOverrides)
  const sourceOverrides = useLibraryStore((s) => s.sourceOverrides)
  const [candidates, setCandidates] = useState<LyricCandidate[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [aiStates, setAiStates] = useState<Record<string, AiState>>({})
  const [localBuiltin, setLocalBuiltin] = useState<{ loading: boolean; raw: string; failed: boolean; error?: string }>({
    loading: false,
    raw: '',
    failed: false
  })
  const runIdRef = useRef(0)
  const userPickedRef = useRef(false)
  const aiJobsRef = useRef<Map<string, AbortController>>(new Map())
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const trackKey = track ? `${track.source}:${track.id}` : ''
  const trackFilePath = track?.source === 'local' ? String(track.filePath || '') : ''
  const override = findLyricOverride(track, overrides, sourceOverrides)

  const loadLocalBuiltin = useCallback(
    (fresh = true) => {
      const target = useAppStore.getState().lyricMatchTrack
      if (!target || target.source !== 'local' || !target.filePath) {
        setLocalBuiltin({ loading: false, raw: '', failed: false })
        return
      }
      setLocalBuiltin((prev) => ({ ...prev, loading: true, error: undefined }))
      readLocalLyricResourceDetailed(target, fresh)
        .then((res) => {
          const current = useAppStore.getState().lyricMatchTrack
          if (!current || current.source !== 'local' || current.filePath !== target.filePath) return
          setLocalBuiltin({ loading: false, raw: res.raw || '', failed: res.failed, error: res.error })
        })
        .catch((err) => {
          const current = useAppStore.getState().lyricMatchTrack
          if (!current || current.source !== 'local' || current.filePath !== target.filePath) return
          setLocalBuiltin({ loading: false, raw: '', failed: true, error: String((err as any)?.message || err) })
        })
    },
    []
  )

  useEffect(() => {
    if (!track || track.source !== 'local' || !track.filePath) {
      setLocalBuiltin({ loading: false, raw: '', failed: false })
      return
    }
    loadLocalBuiltin(true)
  }, [trackKey, trackFilePath, loadLocalBuiltin])

  const abortAllAi = useCallback(() => {
    aiJobsRef.current.forEach((controller) => controller.abort())
    aiJobsRef.current.clear()
  }, [])

  const closeSheet = useCallback(() => {
    abortAllAi()
    close()
  }, [abortAllAi, close])

  const runSearch = (target: typeof track) => {
    if (!target) return
    const runId = ++runIdRef.current
    userPickedRef.current = false
    abortAllAi()
    setLoading(true)
    setCandidates([])
    setSelectedId('')
    setFilter('all')
    setAiStates({})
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
    setSelectedId('')
    setFilter('all')
    if (!track) return
    setAiStates({})
    runSearch(track)
    return () => {
      runIdRef.current++
      abortAllAi()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey])

  useBackLayer(Boolean(track), closeSheet)
  useHorizontalSwipe(sheetRef, {
    enabled: Boolean(track),
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: closeSheet,
    ignoreSelector: 'input, textarea, select',
    minStartX: 28,
    surfaceRef: backdropRef
  })

  useEffect(() => {
    if (!track) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSheet()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [track, closeSheet])

  const sourceTranslated = useCallback(
    (candidate: LyricCandidate) =>
      Boolean(
        candidate.hasTranslation ||
          (override?.candidateId === candidate.id && override.tlyric && !override.aiTranslation)
      ),
    [override]
  )

  const effectiveTlyricFor = useCallback(
    (candidate: LyricCandidate): { tlyric: string; ai: boolean } => {
      const state = aiStates[candidate.id]
      if (state?.phase === 'done' && state.tlyric) return { tlyric: state.tlyric, ai: true }
      if (override?.candidateId === candidate.id && override.aiTranslation && override.tlyric) {
        return { tlyric: override.tlyric, ai: true }
      }
      return { tlyric: candidate.tlyric || '', ai: false }
    },
    [aiStates, override]
  )

  useEffect(() => {
    const visible =
      filter === 'all'
        ? candidates
        : candidates.filter((candidate) =>
            filter === 'translated' ? sourceTranslated(candidate) : !sourceTranslated(candidate)
          )
    const localSelectable = Boolean(track && track.source === 'local' && track.filePath && localBuiltin.raw && !localBuiltin.loading)
    setSelectedId((prev) => {
      if (userPickedRef.current && prev) {
        if (prev === LOCAL_BUILTIN_ID) return localSelectable ? prev : visible[0]?.id || ''
        if (visible.some((candidate) => candidate.id === prev)) return prev
      }
      if (override?.candidateId && visible.some((candidate) => candidate.id === override.candidateId)) {
        return override.candidateId
      }
      // 本地歌曲没有手动歌词覆盖时，默认选中歌曲自带歌词，用户可一键选择后恢复
      if (localSelectable && !override) return LOCAL_BUILTIN_ID
      return visible[0]?.id || (localSelectable ? LOCAL_BUILTIN_ID : '')
    })
  }, [
    candidates,
    filter,
    override?.candidateId,
    override?.tlyric,
    override?.aiTranslation,
    sourceTranslated,
    localBuiltin.loading,
    localBuiltin.raw,
    track
  ])

  const counts = useMemo(() => {
    let translated = 0
    for (const candidate of candidates) if (sourceTranslated(candidate)) translated++
    return { all: candidates.length, translated, original: candidates.length - translated }
  }, [candidates, sourceTranslated])

  const filteredCandidates = useMemo(
    () =>
      filter === 'all'
        ? candidates
        : candidates.filter((candidate) =>
            filter === 'translated' ? sourceTranslated(candidate) : !sourceTranslated(candidate)
          ),
    [candidates, filter, sourceTranslated]
  )

  const cardViews = useMemo(() => {
    if (!track) return []
    return filteredCandidates.map((candidate) => {
      const effective = effectiveTlyricFor(candidate)
      return {
        candidate,
        aiTranslated: effective.ai,
        sourceTranslated: sourceTranslated(candidate),
        preview: buildPreview(candidate.lyric, effective.tlyric, track, effective.ai)
      }
    })
  }, [filteredCandidates, effectiveTlyricFor, sourceTranslated, track])

  const selected = useMemo(
    () => candidates.find((candidate) => candidate.id === selectedId) || null,
    [candidates, selectedId]
  )
  const localBuiltinSelected = selectedId === LOCAL_BUILTIN_ID
  const localBuiltinAvailable = Boolean(track && track.source === 'local' && track.filePath && localBuiltin.raw && !localBuiltin.loading)
  const localBuiltinPreview = useMemo(
    () => (track && localBuiltin.raw ? buildPreview(localBuiltin.raw, '', track, false) : []),
    [track, localBuiltin.raw]
  )

  const selectedSourceTranslated = selected ? sourceTranslated(selected) : false
  const selectedAiState = selected ? aiStates[selected.id] : undefined
  const selectedOverrideAi =
    selected && override?.candidateId === selected.id && override.aiTranslation && override.tlyric
      ? override
      : null
  const selectedAiLoading = selectedAiState?.phase === 'loading'
  const selectedAiDone = Boolean(selectedAiState?.phase === 'done' || selectedOverrideAi)
  const selectedAiChannel =
    selectedAiState?.channel || (selectedOverrideAi?.aiChannel as AiTranslateChannel | undefined)
  const selectedAiIsFallback = selectedAiChannel === 'fallback'
  const selectedForeign =
    selected && track ? isLikelyForeignLyric(selected.lyric, selected.tlyric || '', track) : false
  const showAiPanel = Boolean(
    selected && !selectedSourceTranslated && (selectedForeign || selectedAiState || selectedOverrideAi)
  )

  const selectedAiMeta = useMemo(() => {
    if (!selected) return ''
    let count = selectedAiState?.phase === 'done' ? selectedAiState.translatedCount || 0 : 0
    let channel = selectedAiState?.phase === 'done' ? selectedAiState.channel : undefined
    if (!count && selectedOverrideAi?.tlyric && track) {
      try {
        count = countTranslatedLines(parseLyrics(selected.lyric, selectedOverrideAi.tlyric || '', track))
      } catch {
        count = 0
      }
      channel = selectedOverrideAi.aiChannel
    }
    const parts: string[] = []
    if (count) parts.push(`${count} 行译文`)
    parts.push(channelText(channel))
    return parts.join(' · ')
  }, [selected, selectedAiState, selectedOverrideAi, track])

  if (!track) return null

  const selectCandidate = (candidateId: string) => {
    userPickedRef.current = true
    setSelectedId(candidateId)
  }

  const selectLocalBuiltin = () => {
    userPickedRef.current = true
    setSelectedId(LOCAL_BUILTIN_ID)
  }

  const restoreLocalBuiltin = () => {
    if (!track || track.source !== 'local' || !track.filePath) return
    if (!localBuiltinAvailable) {
      toast.error('没有找到本地歌词', '同目录 .lrc 或音频内嵌歌词均不可用')
      return
    }
    // 清空手动歌词覆盖（写删除墓碑并随云同步），强制重新读取同目录 .lrc / 内嵌歌词
    useLibraryStore.getState().setLyricOverride(track, null)
    void useLyricsStore
      .getState()
      .reload(track)
      .catch(() => undefined)
    toast.success('已恢复本地歌曲自带歌词', '已清除手动歌词并随云同步')
    closeSheet()
  }

  const startAiTranslate = (candidateId: string, force = false) => {
    if (!track || aiJobsRef.current.has(candidateId)) return
    const candidate = candidates.find((item) => item.id === candidateId)
    if (!candidate) return
    const controller = new AbortController()
    aiJobsRef.current.set(candidateId, controller)
    setAiStates((prev) => ({
      ...prev,
      [candidateId]: { phase: 'loading', done: 0, total: 0, channel: 'free' }
    }))
    translateLyricToChinese(candidate, track, {
      settings: useSettingsStore.getState().settings,
      signal: controller.signal,
      force,
      onProgress: (progress) => {
        if (controller.signal.aborted) return
        setAiStates((prev) => ({
          ...prev,
          [candidateId]: {
            phase: 'loading',
            done: progress.done,
            total: progress.total,
            channel: progress.channel
          }
        }))
      }
    })
      .then((result) => {
        if (controller.signal.aborted) return
        setAiStates((prev) => ({
          ...prev,
          [candidateId]: {
            phase: 'done',
            tlyric: result.tlyric,
            translatedCount: result.translatedCount,
            lineCount: result.lineCount,
            channel: result.channel
          }
        }))
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setAiStates((prev) => ({
          ...prev,
          [candidateId]: {
            phase: 'error',
            error: describeAiTranslateError(err)
          }
        }))
      })
      .finally(() => {
        if (aiJobsRef.current.get(candidateId) === controller) aiJobsRef.current.delete(candidateId)
      })
  }

  const applySelected = () => {
    if (localBuiltinSelected) {
      restoreLocalBuiltin()
      return
    }
    if (!selected) return
    const effective = effectiveTlyricFor(selected)
    const useAi = effective.ai && Boolean(effective.tlyric)
    const next: LyricOverride = {
      candidateId: selected.id,
      channel: selected.channel,
      sourceLabel: selected.sourceLabel,
      title: selected.title,
      artist: selected.artist,
      album: selected.album,
      lyric: selected.lyric,
      tlyric: effective.tlyric || '',
      updatedAt: Date.now()
    }
    if (useAi) {
      next.aiTranslation = true
      next.aiChannel =
        aiStates[selected.id]?.channel ||
        (override?.candidateId === selected.id ? override.aiChannel : undefined) ||
        'free'
    }
    useLibraryStore.getState().setLyricOverride(track, next)
    useLyricsStore.getState().applyOverride(track, next)
    const translationTag = useAi ? (selectedAiIsFallback ? '中文翻译' : 'AI 中文翻译') : selectedSourceTranslated ? '含翻译' : '仅原文'
    toast.success('已应用歌词', `${selected.sourceLabel} · ${translationTag} · 已保存并随云同步`)
    closeSheet()
  }

  const artistText = (track.artist || []).join(' / ') || '未知歌手'
  const albumText = track.album && track.album !== '未知专辑' ? ` · ${track.album}` : ''
  const applyLabel = localBuiltinSelected
    ? '恢复本地自带歌词'
    : selectedAiDone
      ? selectedAiIsFallback
        ? '应用歌词 + 中文翻译'
        : '应用歌词 + AI 翻译'
      : selectedSourceTranslated
        ? '应用含翻译歌词'
        : '使用这首歌词'
  const filterItems: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'translated', label: '含翻译', count: counts.translated },
    { key: 'original', label: '仅原文', count: counts.original }
  ]

  return (
    <div
      ref={backdropRef}
      className="lyric-match-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSheet()
      }}
    >
      <div
        ref={sheetRef}
        className="lyric-match-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="重新搜词"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lm-grabber" aria-hidden="true" />
        <div className="lm-head">
          <div className="lm-head-text">
            <h2>重新搜词</h2>
            <p>挑选最贴合的一版 · 支持翻译标注与 AI 补译</p>
          </div>
          <button type="button" className="lm-close" onClick={closeSheet} aria-label="关闭">
            <QqClose size={20} />
          </button>
        </div>

        <div className="lm-track">
          <Cover
            src={track.pic || ''}
            seed={track.name}
            size="100%"
            radius={13}
            className="lm-track-cover"
          />
          <div className="lm-track-meta">
            <strong>{track.name}</strong>
            <span>
              {artistText}
              {albumText}
            </span>
          </div>
          {override ? (
            <span className="lm-track-chip">
              <Check size={11} />
              已固定歌词
            </span>
          ) : (
            <span className="lm-track-chip is-muted">多源匹配</span>
          )}
        </div>

        <div className="lm-scroll">
          {track.source === 'local' && track.filePath && (
            <div className="lm-local-builtin">
              {localBuiltin.loading ? (
                <div className="lm-local-builtin-state is-loading" role="status" aria-live="polite">
                  <QqLoading compact label="正在读取本地歌曲自带歌词…" />
                </div>
              ) : localBuiltin.raw ? (
                <button
                  type="button"
                  className={`lm-card lm-card-local${localBuiltinSelected ? ' active' : ''}`}
                  onClick={selectLocalBuiltin}
                  aria-pressed={localBuiltinSelected}
                >
                  <span className={`lm-radio${localBuiltinSelected ? ' on' : ''}`} aria-hidden="true">
                    {localBuiltinSelected ? <Check size={14} /> : null}
                  </span>
                  <div className="lm-card-top">
                    <span className="lm-source local">本地歌曲自带</span>
                    <span className="lm-badge is-translated">
                      <FileText size={11} />
                      本地原词
                    </span>
                    {!override && (
                      <span className="lm-current-chip">
                        <Check size={11} />
                        当前使用
                      </span>
                    )}
                    {override && <span className="lm-badge is-original">可恢复</span>}
                  </div>
                  <div className="lm-card-title">{track.name}</div>
                  <div className="lm-card-meta">
                    <span className="lm-card-meta-main">同目录 LRC / 音频内嵌歌词 · 不依赖网络</span>
                  </div>
                  <div className="lm-preview">
                    {localBuiltinPreview.length ? (
                      localBuiltinPreview.map((row, index) => (
                        <div className="lm-preview-row" key={index}>
                          <span className="lm-preview-line">{row.text}</span>
                        </div>
                      ))
                    ) : (
                      <em>本地歌词预览不可用，应用后将重新解析</em>
                    )}
                  </div>
                </button>
              ) : (
                <div className="lm-local-builtin-state is-empty">
                  <div className="lm-local-builtin-copy">
                    <span className="lm-source local">本地歌曲自带</span>
                    <strong>{localBuiltin.failed ? '读取本地歌词失败' : '未找到本地歌词'}</strong>
                    <span>{localBuiltin.failed ? localBuiltin.error || '请检查文件权限后重试' : '同目录没有同名 .lrc，音频也未内嵌歌词'}</span>
                  </div>
                  <button type="button" className="lm-state-retry" onClick={() => loadLocalBuiltin(true)}>
                    <RefreshCw size={14} />
                    重新读取
                  </button>
                </div>
              )}
            </div>
          )}

          {candidates.length > 0 && (
            <div className="lm-toolbar">
              <div className="lm-summary">
                <strong>{loading ? `已找到 ${counts.all} 条候选…` : `找到 ${counts.all} 条候选`}</strong>
                <span>
                  {counts.translated} 条含翻译 · {counts.original} 条仅原文
                </span>
              </div>
              <div className="lm-filters" role="tablist" aria-label="按翻译情况筛选歌词">
                {filterItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.key}
                    className={`lm-filter${filter === item.key ? ' active' : ''}`}
                    onClick={() => setFilter(item.key)}
                  >
                    <span>{item.label}</span>
                    <em>{item.count}</em>
                  </button>
                ))}
              </div>
            </div>
          )}

          {loading && candidates.length === 0 && (
            <div className="lm-state is-loading" role="status" aria-live="polite">
              <QqLoading compact label="正在多渠道搜索歌词…" />
              <div className="lm-loading-sources" aria-hidden="true">
                <span className="lm-loading-source">本地 LRC</span>
                <span className="lm-loading-source">LRCLIB</span>
                <span className="lm-loading-source">网易云音乐</span>
                <span className="lm-loading-source">MusicFree</span>
              </div>
              <p className="lm-state-note">正在同时检索当前音源与多个歌词库，找到后会自动优先展示最匹配的一版</p>
            </div>
          )}

          {!loading && candidates.length === 0 && (
            <div className="lm-state is-empty">
              <span className="lm-state-icon">
                <MicVocal size={24} />
              </span>
              <strong>没有找到可用歌词</strong>
              <p className="lm-state-note">
                可以检查网络后重试，或尝试在 MusicFree 音源中搜索这首歌，再回到播放页重新搜词。
              </p>
              <button type="button" className="lm-state-retry" onClick={() => runSearch(track)}>
                <RefreshCw size={14} />
                重新搜索
              </button>
            </div>
          )}

          {candidates.length > 0 && cardViews.length === 0 && !loading && (
            <div className="lm-state is-empty is-filter-empty">
              <span className="lm-state-icon">
                <Languages size={23} />
              </span>
              <strong>{filter === 'translated' ? '这些歌词源都只有原文' : '没有仅原文的候选'}</strong>
              <p className="lm-state-note">
                {filter === 'translated'
                  ? '当前找到的歌词源都不含翻译，可以查看仅原文候选，再用 AI 补全中文翻译。'
                  : '当前找到的候选都自带译文，可以切换到「全部」或「含翻译」查看。'}
              </p>
              <button type="button" className="lm-state-retry" onClick={() => setFilter('all')}>
                查看全部候选
              </button>
            </div>
          )}

          {cardViews.length > 0 && (
            <div className="lm-cards">
              {cardViews.map(({ candidate, aiTranslated, sourceTranslated: hasSourceTranslation, preview }) => {
                const active = candidate.id === selectedId
                const applied = override?.candidateId === candidate.id
                const aiLoading = aiStates[candidate.id]?.phase === 'loading'
                const aiReady = aiTranslated && !aiLoading
                const aiChannel =
                  aiStates[candidate.id]?.channel ||
                  (override?.candidateId === candidate.id && override.aiTranslation ? override.aiChannel : undefined)
                const aiBadgeLabel = aiChannel === 'fallback' ? '中文翻译' : 'AI 翻译'
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={`lm-card${active ? ' active' : ''}`}
                    onClick={() => selectCandidate(candidate.id)}
                    aria-pressed={active}
                  >
                    <span className={`lm-radio${active ? ' on' : ''}`} aria-hidden="true">
                      {active ? <Check size={14} /> : null}
                    </span>
                    <div className="lm-card-top">
                      <span className={`lm-source ${channelClass(candidate.channel)}`}>{candidate.sourceLabel}</span>
                      {aiReady ? (
                        <span className="lm-badge is-ai">
                          {aiChannel === 'fallback' ? <Languages size={11} /> : <Sparkles size={11} />}
                          {aiBadgeLabel}
                        </span>
                      ) : hasSourceTranslation ? (
                        <span className="lm-badge is-translated">
                          <Languages size={11} />
                          含翻译
                        </span>
                      ) : aiLoading ? (
                        <span className="lm-badge is-ai is-loading">
                          <Sparkles size={11} />
                          AI 翻译中
                        </span>
                      ) : (
                        <span className="lm-badge is-original">仅原文</span>
                      )}
                      {applied && (
                        <span className="lm-current-chip">
                          <Check size={11} />
                          当前使用
                        </span>
                      )}
                      <span className={`lm-badge${candidate.synced ? ' is-synced' : ''}`}>
                        {candidate.synced ? <FileText size={11} /> : null}
                        {candidate.synced ? '逐行歌词' : '纯文本'}
                      </span>
                    </div>
                    <div className="lm-card-title">{candidate.title}</div>
                    <div className="lm-card-meta">
                      <span className="lm-card-meta-main" title={[candidate.artist || '未知歌手', candidate.album && candidate.album !== '未知专辑' ? candidate.album : ''].filter(Boolean).join(' · ')}>
                        {[
                          candidate.artist || '未知歌手',
                          candidate.album && candidate.album !== '未知专辑' ? candidate.album : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {candidate.duration ? (
                        <span className="lm-card-meta-duration">{formatDuration(candidate.duration)}</span>
                      ) : null}
                    </div>
                    <div className="lm-preview">
                      {preview.length ? (
                        preview.map((row, index) => (
                          <div className="lm-preview-row" key={index}>
                            <span className="lm-preview-line">{row.text}</span>
                            {row.translation ? (
                              <span className={`lm-preview-trans${row.isAi ? ' is-ai' : ''}`}>
                                {row.translation}
                              </span>
                            ) : null}
                          </div>
                        ))
                      ) : (
                        <em>暂无歌词预览</em>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {loading && candidates.length > 0 && (
            <div className="lm-more">
              <QqLoading compact label="仍在搜索更多歌词源…" />
            </div>
          )}
        </div>

        {showAiPanel && selected && (
          selectedAiState?.phase === 'loading' ? (
            <div className="lm-ai-panel is-loading" role="status" aria-live="polite">
              <div className="lm-ai-loading-row">
                <QqLoading
                  compact
                  label={
                    selectedAiState.channel === 'fallback'
                      ? selectedAiState.total
                        ? `正在在线翻译 ${selectedAiState.done || 0} / ${selectedAiState.total} 行…`
                        : '正在在线翻译歌词…'
                      : selectedAiState.total
                        ? `AI 正在翻译 ${selectedAiState.done || 0} / ${selectedAiState.total} 行…`
                        : 'AI 正在翻译歌词…'
                  }
                />
              </div>
              <span className="lm-ai-note">
                逐行译文保留时间轴；AI 模型繁忙时自动切换备用大模型，质量不达标不会写入歌词。
              </span>
            </div>
          ) : selectedAiState?.phase === 'error' ? (
            <div className="lm-ai-panel is-error">
              <span className="lm-ai-icon">
                <AlertCircle size={18} />
              </span>
              <div className="lm-ai-copy">
                <strong>AI 翻译失败</strong>
                <span>{selectedAiState.error || '请稍后重试'}</span>
              </div>
              <button type="button" className="lm-ai-btn is-ghost" onClick={() => startAiTranslate(selected.id)}>
                重试
              </button>
            </div>
          ) : selectedAiDone ? (
            <div className="lm-ai-panel is-done">
              <span className="lm-ai-icon">
                <Check size={18} />
              </span>
              <div className="lm-ai-copy">
                <strong>{selectedAiIsFallback ? '中文翻译已生成' : 'AI 中文翻译已生成'}</strong>
                <span>{selectedAiMeta}</span>
              </div>
              <button type="button" className="lm-ai-btn is-ghost" onClick={() => startAiTranslate(selected.id, true)}>
                重新生成
              </button>
            </div>
          ) : (
            <div className="lm-ai-panel">
              <span className="lm-ai-icon">
                <Sparkles size={18} />
              </span>
              <div className="lm-ai-copy">
                <strong>外文原词 · 缺少中文翻译</strong>
                <span title="优先使用 AI 实验室配置的模型，额度不足时自动切换公共免费模型">逐行译为简体中文，保留原时间轴</span>
              </div>
              <button type="button" className="lm-ai-btn" onClick={() => startAiTranslate(selected.id)}>
                <Sparkles size={13} />
                AI 翻译
              </button>
            </div>
          )
        )}

        <div className="lm-footer">
          <button type="button" className="lm-btn secondary" onClick={() => runSearch(track)} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'lm-spin' : ''} />
            {loading ? '搜索中' : '重新搜索'}
          </button>
          <button
            type="button"
            className="lm-btn primary"
            onClick={applySelected}
            disabled={localBuiltinSelected ? !localBuiltinAvailable : !selected || selectedAiLoading}
          >
            <Check size={16} />
            {localBuiltinSelected ? applyLabel : selectedAiLoading ? 'AI 翻译中…' : applyLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
