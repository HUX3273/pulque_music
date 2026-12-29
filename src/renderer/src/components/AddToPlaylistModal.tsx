import { useEffect, useState } from 'react'
import { FolderPlus, Plus } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { toast } from '@/store/toast'
import { Modal } from './Modal'
import { Cover } from './Cover'

export function AddToPlaylistModal() {
  const target = useAppStore((s) => s.addToPlaylistTarget)
  const close = useAppStore((s) => s.closeAddToPlaylist)
  const playlists = useLibraryStore((s) => s.playlists)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const addToPlaylist = useLibraryStore((s) => s.addToPlaylist)
  const [name, setName] = useState('')

  useEffect(() => {
    if (target) setName('')
  }, [target])

  const tracks = target || []
  const first = tracks[0]

  const addTo = (playlistId: string, playlistName: string) => {
    const added = addToPlaylist(playlistId, tracks)
    if (added > 0) {
      toast.success('已添加到歌单', `「${playlistName}」新增 ${added} 首歌曲`)
    } else {
      toast.info('歌曲已在该歌单中', playlistName)
    }
    close()
  }

  const createAndAdd = () => {
    const n = name.trim()
    if (!n) return
    const pl = createPlaylist(n)
    addToPlaylist(pl.id, tracks)
    toast.success('已创建歌单并添加歌曲', `「${n}」· ${tracks.length} 首`)
    close()
  }

  return (
    <Modal
      open={Boolean(target)}
      onClose={close}
      title="添加到歌单"
      subtitle={tracks.length > 1 ? `共 ${tracks.length} 首歌曲` : first ? `${first.name} - ${first.artist.join(' / ')}` : ''}
      width={480}
    >
      {first && (
        <div className="add-playlist-preview">
          <Cover src={first.pic} seed={first.name} size={44} radius={10} />
          <div>
            <div className="add-playlist-preview-title">
              {tracks.length > 1 ? `${first.name} 等 ${tracks.length} 首歌曲` : first.name}
            </div>
            <div className="add-playlist-preview-sub">{first.artist.join(' / ') || '未知歌手'}</div>
          </div>
        </div>
      )}

      <div className="add-playlist-list">
        {playlists.length === 0 && (
          <div className="add-playlist-empty">
            <FolderPlus size={20} />
            <span>还没有歌单，在下方创建一个吧</span>
          </div>
        )}
        {playlists.map((pl) => (
          <button key={pl.id} type="button" className="add-playlist-item" onClick={() => addTo(pl.id, pl.name)}>
            <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} size={44} radius={10} />
            <div className="add-playlist-item-text">
              <div className="add-playlist-item-name">{pl.name}</div>
              <div className="add-playlist-item-count">{pl.tracks.length} 首歌曲</div>
            </div>
            <span className="add-playlist-item-add">
              <Plus size={16} />
            </span>
          </button>
        ))}
      </div>

      <form
        className="add-playlist-create"
        onSubmit={(e) => {
          e.preventDefault()
          createAndAdd()
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新建歌单名称"
          maxLength={40}
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={!name.trim()}>
          <Plus size={15} />
          新建并添加
        </button>
      </form>
    </Modal>
  )
}
