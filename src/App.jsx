import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fetchPlaylist, formatTime, loadIframeApi, parsePlaylistId } from './lib/youtube'
import * as store from './lib/storage'
import './App.css'

const API_KEY = import.meta.env.VITE_YT_KEY
const AUTOSAVE_MS = 10_000

// window.YT.PlayerState values, so we don't depend on YT being loaded at render time.
const ENDED = 0
const PLAYING = 1
const PAUSED = 2
const BUFFERING = 3

export default function App() {
  const [tab, setTab] = useState('episodes') // 'episodes' | 'bookmarks'
  const [urlInput, setUrlInput] = useState('')
  // Show the URL box up front only when there's no saved playlist to restore.
  const [showInput, setShowInput] = useState(() => !store.getPlaylist(store.getLastPlaylistId()))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [playlist, setPlaylist] = useState(null) // { id, title, items }
  const [progress, setProgress] = useState(null) // { index, videoId, time, finished }
  const [playerReady, setPlayerReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [clock, setClock] = useState({ now: 0, total: 0 })
  const [resumeOffer, setResumeOffer] = useState(() => !!store.getPlaylist(store.getLastPlaylistId()))
  const [bookmarks, setBookmarks] = useState(() => store.getBookmarks())
  const [toast, setToast] = useState(null)

  // YouTube player callbacks are registered once, so they read live values from refs.
  const containerRef = useRef(null)
  const listRef = useRef(null)
  const playerRef = useRef(null)
  const playlistRef = useRef(null)
  const progressRef = useRef(null)
  const pendingRef = useRef(null) // video to load/cue as soon as the player is ready
  const playedRef = useRef(false) // has the current video actually started playing?
  const toastTimer = useRef(null)

  const showToast = useCallback((msg) => {
    clearTimeout(toastTimer.current)
    setToast(msg)
    toastTimer.current = setTimeout(() => setToast(null), 2200)
  }, [])

  const commitProgress = useCallback((next) => {
    progressRef.current = next
    setProgress(next)
    if (playlistRef.current) store.saveProgress(playlistRef.current.id, next)
  }, [])

  /** Persist the player's current position for the current video. */
  const saveCurrentTime = useCallback(() => {
    const p = playerRef.current
    const prog = progressRef.current
    // Before the video has played, getCurrentTime() can report 0 and would wipe the saved spot.
    if (!p?.getCurrentTime || !prog || !playedRef.current) return
    const videoId = p.getVideoData?.()?.video_id
    if (videoId && videoId !== prog.videoId) return
    const t = p.getCurrentTime()
    if (Number.isFinite(t)) commitProgress({ ...prog, time: Math.floor(t) })
  }, [commitProgress])

  /** Load (autoplay) or cue the pending video into the player, if it is ready. */
  const applyPending = useCallback(() => {
    const p = playerRef.current
    const pend = pendingRef.current
    const item = playlistRef.current?.items[pend?.index]
    if (!p || !pend || !item) return
    pendingRef.current = null
    playedRef.current = false
    const args = { videoId: item.videoId, startSeconds: pend.time || 0 }
    if (pend.autoplay) p.loadVideoById(args)
    else p.cueVideoById(args)
  }, [])

  const playIndex = useCallback(
    (index, start = 0, autoplay = true) => {
      const item = playlistRef.current?.items[index]
      if (!item) return
      commitProgress({
        index,
        videoId: item.videoId,
        time: Math.floor(start),
        finished: progressRef.current?.finished ?? [],
      })
      setResumeOffer(false)
      setClock({ now: start, total: 0 })
      pendingRef.current = { index, time: start, autoplay }
      applyPending()
    },
    [applyPending, commitProgress],
  )

  const openPlaylist = useCallback(
    (pl, { index = 0, time = 0, autoplay = false } = {}) => {
      const saved = store.getProgress(pl.id)
      const i = Math.min(Math.max(index, 0), pl.items.length - 1)
      playlistRef.current = pl
      setPlaylist(pl)
      store.savePlaylist(pl)
      store.setLastPlaylistId(pl.id)
      commitProgress({ index: i, videoId: pl.items[i].videoId, time, finished: saved?.finished ?? [] })
      setClock({ now: time, total: 0 })
      pendingRef.current = { index: i, time, autoplay }
      applyPending()
    },
    [applyPending, commitProgress],
  )

  const handleEnded = useCallback(() => {
    const prog = progressRef.current
    const pl = playlistRef.current
    if (!prog || !pl) return
    const finished = prog.finished.includes(prog.videoId) ? prog.finished : [...prog.finished, prog.videoId]
    commitProgress({ ...prog, finished, time: 0 })
    if (prog.index + 1 < pl.items.length) playIndex(prog.index + 1, 0, true)
    else showToast('Playlist complete ✓')
  }, [commitProgress, playIndex, showToast])

  // Latest handlers for the player's (one-time) event bindings.
  const handlersRef = useRef({})
  useLayoutEffect(() => {
    handlersRef.current = {
    onState(state) {
      setIsPlaying(state === PLAYING || state === BUFFERING)
      if (state === PLAYING) {
        playedRef.current = true
        setResumeOffer(false)
      } else if (state === PAUSED) {
        saveCurrentTime()
      } else if (state === ENDED) {
        handleEnded()
      }
    },
    onError(code) {
      const prog = progressRef.current
      const embedBlocked = code === 101 || code === 150
      showToast(embedBlocked ? 'This video can’t be played here, skipping…' : 'Video failed to load, skipping…')
      if (prog && prog.index + 1 < (playlistRef.current?.items.length ?? 0)) {
        setTimeout(() => playIndex(prog.index + 1, 0, true), 1500)
      }
    },
    }
  })

  // Create the YouTube player once.
  useEffect(() => {
    const container = containerRef.current
    const host = document.createElement('div')
    container.appendChild(host)
    let cancelled = false
    let player

    loadIframeApi().then((YT) => {
      if (cancelled) return
      player = new YT.Player(host, {
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => {
            if (cancelled) return
            playerRef.current = player
            setPlayerReady(true)
          },
          onStateChange: (e) => handlersRef.current.onState(e.data),
          onError: (e) => handlersRef.current.onError(e.data),
        },
      })
    })

    return () => {
      cancelled = true
      playerRef.current = null
      setPlayerReady(false)
      try {
        player?.destroy()
      } catch {
        // ignore
      }
      container.innerHTML = ''
    }
  }, [])

  useEffect(() => {
    if (playerReady) applyPending()
  }, [playerReady, applyPending])

  // On open: restore the last playlist and offer one-tap resume.
  useEffect(() => {
    const lastId = store.getLastPlaylistId()
    const pl = lastId && store.getPlaylist(lastId)
    if (!pl) return
    const saved = store.getProgress(pl.id)
    let index = saved ? pl.items.findIndex((it) => it.videoId === saved.videoId) : 0
    if (index < 0) index = saved?.index ?? 0
    openPlaylist(pl, { index, time: saved?.time ?? 0, autoplay: false })
  }, [openPlaylist])

  // Auto-save every 10s while playing, plus whenever the app is hidden or closed.
  useEffect(() => {
    const id = setInterval(() => {
      if (playerRef.current?.getPlayerState?.() === PLAYING) saveCurrentTime()
    }, AUTOSAVE_MS)
    const onHide = () => document.visibilityState === 'hidden' && saveCurrentTime()
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', saveCurrentTime)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', saveCurrentTime)
    }
  }, [saveCurrentTime])

  // On-screen clock.
  useEffect(() => {
    if (!isPlaying) return
    const id = setInterval(() => {
      const p = playerRef.current
      if (p?.getCurrentTime) setClock({ now: p.getCurrentTime(), total: p.getDuration() })
    }, 1000)
    return () => clearInterval(id)
  }, [isPlaying])

  // Keep the current episode visible in the list.
  useEffect(() => {
    if (tab !== 'episodes') return
    listRef.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [progress?.index, tab])

  // ---------- actions ----------

  async function handleLoad(e) {
    e.preventDefault()
    setError('')
    const id = parsePlaylistId(urlInput)
    if (!id) {
      setError('That doesn’t look like a playlist link (it needs a “list=” part).')
      return
    }
    setLoading(true)
    try {
      saveCurrentTime()
      const pl = await fetchPlaylist(id, API_KEY)
      const saved = store.getProgress(id)
      const index = saved ? Math.max(0, pl.items.findIndex((it) => it.videoId === saved.videoId)) : 0
      const time = saved && pl.items[index]?.videoId === saved.videoId ? saved.time : 0
      openPlaylist(pl, { index, time, autoplay: false })
      setResumeOffer(time > 0 || index > 0)
      setShowInput(false)
      setUrlInput('')
      setTab('episodes')
      showToast(`Loaded ${pl.items.length} videos`)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  function resume() {
    const p = playerRef.current
    if (!p) return
    setResumeOffer(false)
    p.playVideo() // the cued video already starts at the saved second
  }

  function togglePlay() {
    const p = playerRef.current
    if (!p) return
    if (p.getPlayerState() === PLAYING) p.pauseVideo()
    else p.playVideo()
  }

  function seekBy(delta) {
    const p = playerRef.current
    if (!p?.getCurrentTime) return
    const t = Math.max(0, p.getCurrentTime() + delta)
    p.seekTo(t, true)
    setClock((c) => ({ ...c, now: t }))
  }

  function addBookmark() {
    const pl = playlistRef.current
    const prog = progressRef.current
    if (!pl || !prog) return
    const p = playerRef.current
    const live = playedRef.current && p?.getCurrentTime ? p.getCurrentTime() : prog.time
    const bm = {
      playlistId: pl.id,
      videoIndex: prog.index,
      videoId: prog.videoId,
      title: pl.items[prog.index].title,
      timestamp: Math.floor(live),
      savedAt: new Date().toISOString(),
    }
    const next = [bm, ...bookmarks]
    setBookmarks(next)
    store.saveBookmarks(next)
    showToast(`🔖 Saved #${bm.videoIndex + 1} at ${formatTime(bm.timestamp)}`)
  }

  function deleteBookmark(savedAt) {
    const next = bookmarks.filter((b) => b.savedAt !== savedAt)
    setBookmarks(next)
    store.saveBookmarks(next)
  }

  function jumpToBookmark(bm) {
    const current = playlistRef.current
    const pl = current?.id === bm.playlistId ? current : store.getPlaylist(bm.playlistId)
    if (!pl) {
      showToast('That playlist isn’t saved on this device')
      return
    }
    let index = pl.items.findIndex((it) => it.videoId === bm.videoId)
    if (index < 0) index = bm.videoIndex
    setTab('episodes')
    setResumeOffer(false)

    const p = playerRef.current
    if (pl === current && progressRef.current?.videoId === bm.videoId && playedRef.current && p) {
      p.seekTo(bm.timestamp, true)
      p.playVideo()
      commitProgress({ ...progressRef.current, time: bm.timestamp })
    } else if (pl === current) {
      playIndex(index, bm.timestamp, true)
    } else {
      saveCurrentTime()
      openPlaylist(pl, { index, time: bm.timestamp, autoplay: true })
    }
  }

  // ---------- render ----------

  const items = playlist?.items ?? []
  const current = progress ? items[progress.index] : null
  const finished = new Set(progress?.finished ?? [])
  const hasPrev = progress && progress.index > 0
  const hasNext = progress && progress.index < items.length - 1

  return (
    <div className="app">
      <header className="top">
        <div className="top-title">
          <span className="brand">Tafsir Player</span>
          {playlist && <span className="pl-title">{playlist.title}</span>}
        </div>
        {playlist && (
          <button className="link-btn" onClick={() => setShowInput((s) => !s)}>
            {showInput ? 'Cancel' : 'Change'}
          </button>
        )}
      </header>

      {!API_KEY && (
        <p className="warn">
          No API key. Add <code>VITE_YT_KEY=…</code> to <code>.env.local</code>, then restart the dev server.
        </p>
      )}

      {showInput && (
        <form className="load-form" onSubmit={handleLoad}>
          <input
            type="url"
            inputMode="url"
            placeholder="Paste a YouTube playlist link"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            autoFocus={!playlist}
          />
          <button type="submit" className="btn primary" disabled={loading || !urlInput.trim()}>
            {loading ? 'Loading…' : 'Load'}
          </button>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      <section className={`player-wrap ${playlist ? '' : 'hidden'}`}>
        <div className="video" ref={containerRef} />

        {resumeOffer && current && (
          <button className="resume" onClick={resume} disabled={!playerReady}>
            {playerReady ? `▶ Resume #${progress.index + 1} at ${formatTime(progress.time)}` : 'Loading player…'}
          </button>
        )}

        {current && (
          <div className="now">
            <div className="now-num">#{progress.index + 1} of {items.length}</div>
            <div className="now-title">{current.title}</div>
            <div className="now-time">
              {formatTime(clock.now)}
              {clock.total > 0 && ` / ${formatTime(clock.total)}`}
            </div>
          </div>
        )}

        <div className="controls">
          <button className="btn ctl" onClick={() => seekBy(-15)} disabled={!playerReady} aria-label="Back 15 seconds">
            <span className="ctl-icon">↺</span>
            <span className="ctl-label">15s</span>
          </button>
          <button className="btn ctl play" onClick={togglePlay} disabled={!playerReady} aria-label={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? '❚❚' : '▶'}
          </button>
          <button className="btn ctl" onClick={() => seekBy(30)} disabled={!playerReady} aria-label="Forward 30 seconds">
            <span className="ctl-icon">↻</span>
            <span className="ctl-label">30s</span>
          </button>
        </div>

        <div className="controls two">
          <button className="btn ctl" onClick={() => playIndex(progress.index - 1)} disabled={!playerReady || !hasPrev}>
            ⏮ Prev
          </button>
          <button className="btn ctl" onClick={() => playIndex(progress.index + 1)} disabled={!playerReady || !hasNext}>
            Next ⏭
          </button>
        </div>

        <button className="btn bookmark" onClick={addBookmark} disabled={!current}>
          🔖 Bookmark
        </button>
      </section>

      {playlist && (
        <>
          <nav className="tabs">
            <button className={tab === 'episodes' ? 'active' : ''} onClick={() => setTab('episodes')}>
              Videos ({items.length})
            </button>
            <button className={tab === 'bookmarks' ? 'active' : ''} onClick={() => setTab('bookmarks')}>
              Bookmarks ({bookmarks.length})
            </button>
          </nav>

          {tab === 'episodes' ? (
            <ol className="list" ref={listRef}>
              {items.map((it, i) => {
                const isCurrent = i === progress?.index
                return (
                  <li key={it.videoId + i}>
                    <button
                      className={`row ${isCurrent ? 'current' : ''}`}
                      data-current={isCurrent}
                      onClick={() => playIndex(i)}
                    >
                      <span className="num">{i + 1}</span>
                      <span className="row-title">{it.title}</span>
                      <span className="mark">{isCurrent ? (isPlaying ? '♪' : '•') : finished.has(it.videoId) ? '✓' : ''}</span>
                    </button>
                  </li>
                )
              })}
            </ol>
          ) : (
            <BookmarkList bookmarks={bookmarks} onJump={jumpToBookmark} onDelete={deleteBookmark} />
          )}
        </>
      )}

      {/* Bookmarks stay reachable even before any playlist is loaded. */}
      {!playlist && bookmarks.length > 0 && (
        <BookmarkList bookmarks={bookmarks} onJump={jumpToBookmark} onDelete={deleteBookmark} />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}

function BookmarkList({ bookmarks, onJump, onDelete }) {
  if (!bookmarks.length) {
    return <p className="empty">No bookmarks yet. Tap 🔖 Bookmark while listening to save your spot.</p>
  }
  return (
    <ul className="list">
      {bookmarks.map((b) => (
        <li key={b.savedAt} className="bm">
          <button className="row" onClick={() => onJump(b)}>
            <span className="num">{b.videoIndex + 1}</span>
            <span className="row-title">
              {b.title}
              <span className="bm-meta">
                at {formatTime(b.timestamp)} · {new Date(b.savedAt).toLocaleDateString()}
              </span>
            </span>
          </button>
          <button className="bm-del" onClick={() => onDelete(b.savedAt)} aria-label="Delete bookmark">
            ✕
          </button>
        </li>
      ))}
    </ul>
  )
}
