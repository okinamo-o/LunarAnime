const PROXY_BASE = '/api/proxy';

export const FALLBACK_POSTER = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1a1a2e"/><stop offset="100%" stop-color="#0f0f1a"/></linearGradient></defs><rect width="400" height="600" fill="url(#bg)"/><text x="200" y="290" fill="#6c6c8a" font-family="sans-serif" font-size="48" text-anchor="middle">🌙</text><text x="200" y="340" fill="#8e8ea8" font-family="sans-serif" font-size="18" text-anchor="middle">LunarAnime</text></svg>`
)}`;

export const isSafeHttpUrl = (url) => {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

export const getImageUrl = (path) => {
  if (!path || typeof path !== 'string' || path.includes('default.png') || path.includes('default.jpg')) {
    return FALLBACK_POSTER;
  }
  if (!isSafeHttpUrl(path)) {
    return FALLBACK_POSTER;
  }
  // Dead legacy domains (animelek is offline and causes 500 timeout errors)
  if (/animelek\.(top|me|com)/i.test(path)) {
    return FALLBACK_POSTER;
  }
  if (path.includes('anime4up') || path.includes('witanime') || path.includes('shahiid-anime')) {
    return `${PROXY_BASE}?action=image&url=${encodeURIComponent(path)}`;
  }
  return path;
};

export const handleImageError = (e) => {
  if (e.currentTarget.dataset.fallbackApplied) return;
  e.currentTarget.dataset.fallbackApplied = '1';
  e.currentTarget.src = FALLBACK_POSTER;
};

export const getBackdropUrl = (path) => path ? getImageUrl(path) : null;

const fetchProxy = async (params) => {
  const query = new URLSearchParams(params).toString();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 18000); // 18s timeout
  try {
    const res = await fetch(`${PROXY_BASE}?${query}`, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`Proxy Error: ${res.status}`);
    return res.json();
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال. يرجى المحاولة مرة أخرى.');
    }
    throw err;
  }
};

export const getTrending = () => fetchProxy({ action: 'trending' });
export const getPopular = (page = 1) => fetchProxy({ action: 'popular', page });
export const getLatestEpisodes = () => fetchProxy({ action: 'latest-episodes' });
export const getAnimeDetails = (id) => fetchProxy({ action: 'details', id });
export const getDetails = (type, id) => getAnimeDetails(id);
export const getSeasonEpisodes = (seasonUrl, page = 1) => fetchProxy({ action: 'season-episodes', url: seasonUrl, page });
export const searchMulti = (q, page = 1) => fetchProxy({ action: 'search', q, page });
export const getLauncherStream = (type, id, season, episodeSlug) => fetchProxy({ action: 'launcher', id, episode: episodeSlug });
export const discoverByGenre = (type, genre, page = 1) => fetchProxy({ action: 'discover', category: 'anime-genre', slug: genre, page });
export const getSubtitleTrackUrl = (url) => `${PROXY_BASE}?action=subtitle&url=${encodeURIComponent(url)}`;
