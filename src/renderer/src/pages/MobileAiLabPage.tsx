import { useMemo, useState } from 'react'
import type { Track } from '@shared/types'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL, hasCustomAiConfig } from '@shared/aiModels'
import { AUTO_AI_PROVIDER_LABELS, pooledChat, resetAiPoolHealth } from '@/lib/aiPool'
import { Loader2 } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn, safeError, sourceLabel } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { QqAi, QqPlay, QqSearch, QqSettings } from '@/components/QqIcons'

const QUICK_PROMPTS = ['雨天通勤的华语女声', '深夜放松的轻音乐', '像孙燕姿一样的女声', '跑步节奏 140BPM', '2008 年前后的华语经典']

const FEATURES = [
  { key: 'chat', title: '对话点歌', desc: '一句话描述心情或场景，AI 解析意图并匹配真实歌曲' },
  { key: 'playlist', title: '文字生成歌单', desc: '生成标题、简介与标签，一键播放或保存为我的歌单' },
  { key: 'heart', title: '心动模式', desc: '以当前歌曲为种子生成相似队列（规划中）' },
  { key: 'daily', title: '每日推荐理由', desc: '为每日 30 首生成个性化推荐解释（规划中）' },
  { key: 'lyrics', title: '歌词翻译 / 解释', desc: '重新搜词页 AI 中文翻译（已上线）；逐句含义与创作背景持续完善' },
  { key: 'report', title: 'AI 听歌报告', desc: '根据本地历史生成周报、月报与偏好总结（规划中）' },
  { key: 'clean', title: '本地曲库整理', desc: '识别版本、重复、缺失封面歌词并一键修复（规划中）' },
  { key: 'dj', title: 'AI DJ 电台', desc: '生成串场词与主题电台，配合系统 TTS（规划中）' }
]

interface AiResult {
  title: string
  description: string
  tags: string[]
  tracks: Track[]
}

function norm(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function extractJson(text: string): any {
  const raw = String(text || '').trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 返回的内容不是有效 JSON')
  return JSON.parse(body.slice(start, end + 1))
}

function pickBestTrack(name: string, artist: string, items: Track[]): Track | null {
  const n = norm(name)
  const a = norm(artist)
  if (!n) return null
  let best: Track | null = null
  let bestScore = -1
  for (const item of items) {
    const inName = norm(item.name)
    if (!inName) continue
    const nameOk = inName === n || inName.includes(n) || n.includes(inName)
    if (!nameOk) continue
    const artists = (item.artist || []).map(norm)
    const artistOk = !a || artists.some((x) => x.includes(a) || a.includes(x))
    let score = inName === n ? 6 : 2
    if (artistOk) score += 4
    if (item.source === 'netease') score += 1
    if (score > bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}

function readFeatureState(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('qiyin_ai_features')
    if (raw) return JSON.parse(raw)
  } catch {
    // ignore
  }
  return { chat: true, playlist: true }
}

export function MobileAiLabPage() {
  const navigate = useAppStore((s) => s.navigate)
  const favorites = useLibraryStore((s) => s.favorites)
  const history = useLibraryStore((s) => s.history)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const addToPlaylist = useLibraryStore((s) => s.addToPlaylist)
  const playAll = usePlayerStore((s) => s.playAll)
  const settings = useSettingsStore((s) => s.settings)
  const updateSettings = useSettingsStore((s) => s.update)
  const [prompt, setPrompt] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AiResult | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const initialCustomAi = hasCustomAiConfig(settings)
  const [baseUrl, setBaseUrl] = useState(initialCustomAi ? settings.aiBaseUrl || '' : '')
  const [apiKey, setApiKey] = useState(initialCustomAi ? settings.aiApiKey || '' : '')
  const [model, setModel] = useState(initialCustomAi ? settings.aiModel || '' : '')
  const [testing, setTesting] = useState(false)
  const [testText, setTestText] = useState('')
  const [features, setFeatures] = useState<Record<string, boolean>>(() => readFeatureState())

  const topArtists = useMemo(() => {
    const counts = new Map<string, number>()
    for (const t of favorites) for (const a of t.artist || []) counts.set(a, (counts.get(a) || 0) + 1)
    for (const h of history.slice(0, 30)) for (const a of h.track.artist || []) counts.set(a, (counts.get(a) || 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name)
  }, [favorites, history])

  const toggleFeature = (key: string) => {
    setFeatures((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      try {
        localStorage.setItem('qiyin_ai_features', JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }

  const saveConfig = () => {
    const nextBase = baseUrl.trim().replace(/\/+$/, '')
    const nextModel = model.trim()
    if (!nextBase && !nextModel) {
      updateSettings({ aiBaseUrl: DEFAULT_AI_BASE_URL, aiApiKey: '', aiModel: DEFAULT_AI_MODEL })
      resetAiPoolHealth()
      toast.success('已启用智能多模型', '自动选择当前可用且中文表达更好的模型，遇到限流自动切换')
      return
    }
    if (!/^https?:\/\//i.test(nextBase) || !nextModel) {
      toast.error('配置不完整', 'Base URL 需以 http(s):// 开头并填写模型名称；全部留空即可恢复智能自动')
      return
    }
    updateSettings({ aiBaseUrl: nextBase, aiApiKey: apiKey.trim(), aiModel: nextModel })
    resetAiPoolHealth()
    toast.success('自定义 AI 配置已保存', '翻译时优先使用它，额度不足或不可用时会自动切换内置免费模型池')
  }

  const useAutoConfig = () => {
    setBaseUrl('')
    setApiKey('')
    setModel('')
    updateSettings({ aiBaseUrl: DEFAULT_AI_BASE_URL, aiApiKey: '', aiModel: DEFAULT_AI_MODEL })
    resetAiPoolHealth()
    toast.success('已恢复智能多模型', '无需配置 Key，自动在多个免费高质量模型间容错切换')
  }

  const testConfig = async () => {
    setTesting(true)
    setTestText('')
    try {
      const nextBase = baseUrl.trim().replace(/\/+$/, '')
      const nextModel = model.trim()
      const preferCustom = nextBase && nextModel ? { baseUrl: nextBase, apiKey: apiKey.trim(), model: nextModel, timeoutMs: 30000 } : null
      const res = await pooledChat({
        messages: [{ role: 'user', content: '请只回复：OK' }],
        temperature: 0.2,
        maxTokens: 100,
        preferCustom
      })
      setTestText(res.ok ? `连接成功（${res.providerName}）：${String(res.text || '').slice(0, 80)}` : `连接失败：${res.error || '未知错误'}`)
    } catch (err) {
      setTestText(`连接失败：${safeError(err)}`)
    } finally {
      setTesting(false)
    }
  }

  const searchFallback = (keyword: string) => {
    navigate({ name: 'search', query: keyword })
  }

  const askAi = async (raw = prompt) => {
    const text = raw.trim()
    if (!text) return
    if (!configOpen) setConfigOpen(false)
    setLoading(true)
    setError('')
    setResult(null)
    try {
      const context = topArtists.length ? `用户常听歌手：${topArtists.join('、')}。` : ''
      const preferCustom = hasCustomAiConfig(settings)
        ? {
            baseUrl: String(settings.aiBaseUrl || '').trim().replace(/\/+$/, ''),
            apiKey: String(settings.aiApiKey || '').trim(),
            model: String(settings.aiModel || '').trim(),
            timeoutMs: 45000
          }
        : null
      const res = await pooledChat({
        messages: [
          {
            role: 'system',
            content:
              '你是PQ音乐 App 的 AI 音乐策划。根据用户的心情、场景或文字描述，生成一个真实可播放的歌单。只返回严格 JSON，不要 Markdown，不要解释：{"title":"歌单标题","description":"一句简介","tags":["标签1","标签2"],"songs":[{"name":"真实歌名","artist":"真实歌手"}]}。songs 返回 10 首真实存在的歌曲，优先华语流行/经典/独立，可包含英文歌；不要编造不存在的歌名。'
          },
          { role: 'user', content: `${context}需求：${text}` }
        ],
        temperature: 0.6,
        maxTokens: 1800,
        preferCustom
      })
      if (!res.ok) throw new Error(res.error || 'AI 请求失败')
      const parsed = extractJson(res.text || '')
      const songs: { name: string; artist: string }[] = Array.isArray(parsed.songs)
        ? parsed.songs
            .map((s: any) => (typeof s === 'string' ? { name: s, artist: '' } : { name: String(s?.name || ''), artist: String(s?.artist || '') }))
            .filter((s: any) => s.name)
        : []
      const matched: Track[] = []
      const seen = new Set<string>()
      for (const song of songs.slice(0, 10)) {
        const query = `${song.name} ${song.artist}`.trim()
        try {
          const sr = await window.pulque.api.search(query, 'all', 1, 4)
          const pick = pickBestTrack(song.name, song.artist, sr.items || [])
          if (pick && !seen.has(`${pick.source}:${pick.id}`)) {
            seen.add(`${pick.source}:${pick.id}`)
            matched.push(pick)
          }
        } catch {
          // skip failed song
        }
        await sleep(120)
        if (matched.length >= 8) break
      }
      if (!matched.length) {
        const sr = await window.pulque.api.search(text, 'all', 1, 10)
        matched.push(...(sr.items || []).slice(0, 10))
      }
      if (!matched.length) throw new Error('没有匹配到可播放的歌曲，请换个描述试试')
      setResult({
        title: String(parsed.title || `AI 歌单 · ${text.slice(0, 12)}`),
        description: String(parsed.description || '由 AI 实验室根据你的描述生成'),
        tags: Array.isArray(parsed.tags) ? parsed.tags.map((t: any) => String(t)).slice(0, 4) : [],
        tracks: matched
      })
    } catch (err: any) {
      setError(String(err?.message || err || 'AI 生成失败'))
    } finally {
      setLoading(false)
    }
  }

  const playResult = () => {
    if (!result?.tracks.length) return
    playAll(result.tracks, 0).catch(() => undefined)
    toast.success('开始播放', result.title)
  }

  const saveResult = () => {
    if (!result?.tracks.length) return
    const pl = createPlaylist(result.title, result.description)
    addToPlaylist(pl.id, result.tracks)
    toast.success('已保存为歌单', result.title)
    navigate({ name: 'user-playlist', id: pl.id })
  }

  return (
    <div className="mobile-page qq-ailab">
      <div className="qq-ailab-top">
        <div className="qq-ailab-title-wrap">
          <div className="qq-ailab-title">
            <span className="qq-ailab-orb"><QqAi size={18} /></span>
            <h1>AI 实验室</h1>
            <span className="qq-ailab-beta">BETA</span>
          </div>
          <p>内置多模型智能路由 · 自动避开限流与失效模型</p>
        </div>
        <button type="button" className="qq-ailab-config-btn" onClick={() => setConfigOpen((v) => !v)} aria-label="AI 配置">
          <QqSettings size={22} />
        </button>
      </div>

      {configOpen && (
        <div className="qq-ailab-config">
          <div className="qq-ailab-config-head">
            <strong>翻译模型配置（默认智能自动）</strong>
            <button type="button" onClick={() => setConfigOpen(false)}>收起</button>
          </div>
          <label>
            <span>Base URL（自定义，可选）</span>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="留空 = 智能自动选择" />
          </label>
          <label>
            <span>API Key（自定义，可选）</span>
            <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="留空即可；仅自定义模型需要" />
          </label>
          <label>
            <span>模型（自定义，可选）</span>
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="留空 = 智能自动选择" />
          </label>
          <p className="qq-ailab-model-note">
            内置模型池：{AUTO_AI_PROVIDER_LABELS.join(' / ')}。默认根据实时健康度自动选择可用且中文表达更好的模型；
            任一路由返回 402、429、超时或译文质量不达标，都会立即切换下一路，不会卡死在单个模型上。
          </p>
          <p className="qq-ailab-model-note">
            当前：{hasCustomAiConfig(settings) ? `${settings.aiBaseUrl} · ${settings.aiModel}（自定义优先，失败自动切换内置池）` : '智能多模型自动选择（无需 API Key）'}
          </p>
          <div className="qq-ailab-config-actions">
            <button type="button" className="primary" onClick={saveConfig}>保存配置</button>
            <button type="button" onClick={() => testConfig().catch(() => undefined)} disabled={testing}>
              {testing ? <Loader2 size={14} className="spin" /> : null}
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button type="button" onClick={useAutoConfig}>恢复智能自动</button>
          </div>
          {testText && <div className="qq-ailab-test">{testText}</div>}
        </div>
      )}

      <div className="qq-ailab-hero">
        <div className="qq-ailab-hero-glow" />
        <div className="qq-ailab-hero-head">
          <span className="qq-ailab-hero-orb"><QqAi size={24} /></span>
          <div>
            <h2>告诉 AI 你想听什么</h2>
            <p>用一句话描述心情、场景或喜欢的风格，生成真实可播放的歌单</p>
          </div>
        </div>
        <div className="qq-ailab-input-wrap">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="例如：下雨天通勤路上听的华语女声，不要太吵，带一点治愈感"
            rows={3}
            maxLength={200}
          />
          <button
            type="button"
            className="qq-ailab-send"
            onClick={() => askAi().catch(() => undefined)}
            disabled={loading || !prompt.trim()}
          >
            {loading ? <Loader2 size={18} className="spin" /> : <QqAi size={18} />}
            {loading ? 'AI 正在选歌…' : '生成歌单'}
          </button>
        </div>
        <div className="qq-ailab-quick">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => {
                setPrompt(q)
                askAi(q).catch(() => undefined)
              }}
            >
              {q}
            </button>
          ))}
        </div>
        {error && (
          <div className="qq-ailab-error">
            <span>{error}</span>
            <button type="button" onClick={() => searchFallback(prompt || '华语流行')}>先用搜索试试</button>
          </div>
        )}
      </div>

      {result && (
        <div className="qq-ailab-result">
          <div className="qq-ailab-result-head">
            <div>
              <h2>{result.title}</h2>
              <p>{result.description}</p>
              {result.tags.length > 0 && (
                <div className="qq-ailab-tags">
                  {result.tags.map((t) => <span key={t}>{t}</span>)}
                </div>
              )}
            </div>
            <span className="qq-ailab-result-count">{result.tracks.length} 首</span>
          </div>
          <div className="qq-ailab-result-actions">
            <button type="button" className="primary" onClick={playResult}><QqPlay size={15} />播放全部</button>
            <button type="button" onClick={saveResult}>保存为歌单</button>
          </div>
          <div className="qq-ailab-tracks">
            {result.tracks.map((track, i) => (
              <div key={`${track.source}:${track.id}:${i}`} className="qq-ailab-track">
                <span className="qq-ailab-track-index">{String(i + 1).padStart(2, '0')}</span>
                <Cover src={track.pic} seed={track.name} track={track} className="qq-ailab-track-cover" />
                <div className="qq-ailab-track-info">
                  <strong>{track.name}</strong>
                  <span>{track.artist.join(' / ') || '未知歌手'}</span>
                </div>
                <em className={`qq-source-tag source-${track.source}`}>{sourceLabel(track.source)}</em>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="qq-ailab-features">
        <div className="qq-ailab-section-head">
          <h2>实验功能</h2>
          <span>开关仅影响实验入口内的功能显隐</span>
        </div>
        <div className="qq-ailab-feature-grid">
          {FEATURES.map((f) => {
            const ready = f.key === 'chat' || f.key === 'playlist'
            const on = features[f.key] ?? ready
            return (
              <div key={f.key} className={cn('qq-ailab-feature', on && 'on')}>
                <div className="qq-ailab-feature-head">
                  <strong>{f.title}</strong>
                  <button
                    type="button"
                    className={cn('qq-ailab-switch', on && 'on')}
                    onClick={() => toggleFeature(f.key)}
                    aria-label={`${f.title}开关`}
                  >
                    <i />
                  </button>
                </div>
                <p>{f.desc}</p>
                <span className={cn('qq-ailab-feature-tag', ready ? 'ready' : '')}>{ready ? '可用' : '规划中'}</span>
              </div>
            )
          })}
        </div>
        <button type="button" className="qq-ailab-search-entry" onClick={() => navigate({ name: 'search' })}>
          <QqSearch size={17} />
          <span>先去搜索歌曲、歌手或歌单</span>
          <em>搜索</em>
        </button>
      </div>
    </div>
  )
}
