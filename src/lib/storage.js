// Thin localStorage wrapper. All keys are namespaced with "tp:".
const KEYS = {
  last: 'tp:last',
  bookmarks: 'tp:bookmarks',
  playlist: (id) => `tp:pl:${id}`,
  progress: (id) => `tp:prog:${id}`,
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Quota exceeded or storage disabled: nothing sensible to do.
  }
}

export const getLastPlaylistId = () => read(KEYS.last, null)
export const setLastPlaylistId = (id) => write(KEYS.last, id)

// { id, title, items: [{ videoId, title }], fetchedAt }
export const getPlaylist = (id) => read(KEYS.playlist(id), null)
export const savePlaylist = (pl) => write(KEYS.playlist(pl.id), pl)

// { index, videoId, time, finished: [videoId] }
export const getProgress = (id) => read(KEYS.progress(id), null)
export const saveProgress = (id, progress) => write(KEYS.progress(id), progress)

// [{ playlistId, videoIndex, videoId, title, timestamp, savedAt }]
export const getBookmarks = () => read(KEYS.bookmarks, [])
export const saveBookmarks = (list) => write(KEYS.bookmarks, list)
