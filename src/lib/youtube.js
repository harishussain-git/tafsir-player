const API = 'https://www.googleapis.com/youtube/v3'

/** Accepts a playlist URL (any youtube.com / youtu.be form with ?list=) or a bare list ID. */
export function parsePlaylistId(input) {
  const text = (input || '').trim()
  if (!text) return null
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`)
    const list = url.searchParams.get('list')
    if (list) return list
  } catch {
    // not a URL, fall through
  }
  return /^[A-Za-z0-9_-]{10,}$/.test(text) ? text : null
}

async function getJson(path, params) {
  const url = new URL(`${API}/${path}`)
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v)
  const res = await fetch(url)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || `YouTube API error ${res.status}`)
  return data
}

/** Fetches the playlist title and every playable item, following pageToken 50 at a time. */
export async function fetchPlaylist(playlistId, key) {
  if (!key) throw new Error('Missing API key: set VITE_YT_KEY in .env.local and restart the dev server.')

  const meta = await getJson('playlists', { part: 'snippet', id: playlistId, key })
  const title = meta.items?.[0]?.snippet?.title || 'Playlist'

  const items = []
  let pageToken = ''
  for (let page = 0; page < 200; page++) {
    const data = await getJson('playlistItems', {
      part: 'snippet,status',
      maxResults: '50',
      playlistId,
      pageToken,
      key,
    })
    for (const it of data.items || []) {
      const privacy = it.status?.privacyStatus
      if (privacy !== 'public' && privacy !== 'unlisted') continue // skip private / deleted
      items.push({ videoId: it.snippet.resourceId.videoId, title: it.snippet.title })
    }
    pageToken = data.nextPageToken
    if (!pageToken) break
  }

  if (!items.length) throw new Error('No playable videos found in this playlist.')
  return { id: playlistId, title, items, fetchedAt: Date.now() }
}

let apiPromise
/** Loads the YouTube IFrame Player API once and resolves with window.YT. */
export function loadIframeApi() {
  if (apiPromise) return apiPromise
  apiPromise = new Promise((resolve) => {
    if (window.YT?.Player) return resolve(window.YT)
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      resolve(window.YT)
    }
    const s = document.createElement('script')
    s.src = 'https://www.youtube.com/iframe_api'
    document.head.appendChild(s)
  })
  return apiPromise
}

/** 75 -> "01:15", 3725 -> "1:02:05" */
export function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0))
  const h = Math.floor(s / 3600)
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${m}:${sec}` : `${m}:${sec}`
}
