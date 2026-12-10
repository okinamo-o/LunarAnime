import axios from 'axios';
import { load } from 'cheerio';

const BASE_URL = 'https://shahiid-anime.net';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
  'Referer': `${BASE_URL}/`,
  'DNT': '1',
  'Connection': 'keep-alive',
  'Upgrade-Insecure-Requests': '1',
};

const detailsCache = new Map();
const popularCache = new Map();
let _homeCache = { data: null, timestamp: 0 };
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const MAX_DETAILS_CACHE = 200;
const MAX_POPULAR_CACHE = 50;
const MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB

function setBoundedCache(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

function fetchHtml(url, extraConfig = {}) {
  return axios.get(url, {
    headers: DEFAULT_HEADERS,
    timeout: 15000,
    maxContentLength: MAX_HTML_BYTES,
    maxBodyLength: MAX_HTML_BYTES,
    ...extraConfig,
  });
}

// ==========================================
// HELPERS
// ==========================================
function safeDecode(str) {
  if (!str) return '';
  try {
    return decodeURIComponent(String(str));
  } catch {
    return String(str);
  }
}

function encodeSlug(slug) {
  return encodeURIComponent(safeDecode(slug));
}

function upgradePoster(img) {
  if (!img) return null;
  return img
    .replace(/\?resize=\d+%2C\d+&ssl=1/, '?ssl=1')
    .replace(/-\d+x\d+(\.(?:jpg|jpeg|png|webp))(\?.*)?$/i, '$1$2');
}

function cleanTitle(raw) {
  if (!raw) return '';
  const cleaned = raw
    .replace(/^مشاهدة\s+وتحميل\s+/g, '')
    .replace(/\s*مترجم[ةه]?\s*/g, ' ')
    .replace(/\s*مدبلج[ةه]?\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw.trim();
}

function normalizeEmbedUrl(src) {
  if (!src || typeof src !== 'string') return null;
  let url = src.trim();
  if (url.startsWith('//')) url = `https:${url}`;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
  if (/facebook\.com|twitter\.com|challenges\.cloudflare|google-analytics|doubleclick/i.test(url)) return null;
  return url;
}

function extractEpisodeNumber(text, slug, fallbackNum) {
  const decodedSlug = safeDecode(slug);
  const textMatch = (text || '').match(/الحلقة\s*(\d+(?:\.\d+)?)/);
  if (textMatch) return parseFloat(textMatch[1]);

  const slugEpMatch = decodedSlug.match(/(?:ep-?|الحلقة-?)(\d+(?:-\d+)?)/i);
  if (slugEpMatch) {
    // Handle e.g. "1128-5" -> 1128.5
    const normalized = slugEpMatch[1].replace('-', '.');
    const parsed = parseFloat(normalized);
    if (!Number.isNaN(parsed)) return parsed;
  }

  const trailingMatch = (text || '').match(/(\d+(?:\.\d+)?)\s*(?:مترجمة|مدبلجة|الأخيرة|والأخيرة|$)/);
  if (trailingMatch) return parseFloat(trailingMatch[1]);

  return fallbackNum;
}

// ==========================================
// CARD PARSER (.one-poster grid items)
// ==========================================
function parseCardGrid(html, filterType = null) {
  const $ = load(html);
  const results = [];
  const seen = new Set();

  $('.one-poster').each((i, el) => {
    const linkEl = $(el).find('a').first();
    const link = linkEl.attr('href') || '';
    const title = $(el).find('h2 a, h3 a').first().text().trim() || $(el).find('h2, h3').first().text().trim();
    if (!title || !link) return;

    const rawImg = $(el).find('img.wp-post-image').attr('src') || $(el).find('img').first().attr('src') || '';
    const img = upgradePoster(rawImg);

    const animeType = $(el).find('.poster-type').text().trim() || '';
    const ratingText = $(el).find('.rated-poster').text().trim().replace(/[^\d.]/g, '');
    const rating = ratingText ? parseFloat(ratingText) : null;

    // URLs: /series/slug/, /seasons/slug/, /episodes/slug/, /episodesDubbed/slug/, /anime/slug/
    const urlMatch = link.match(/\/(series|seasons|episodes|episodesDubbed|anime|seriesDubbed|seasonsDubbed)\/([^/]+)\/?$/);
    if (!urlMatch) return;

    const category = urlMatch[1];
    const slug = safeDecode(urlMatch[2]);

    if (filterType === 'episodes' && category !== 'episodes') return;
    if (filterType === 'series' && !['series', 'seriesDubbed'].includes(category)) return;

    if (seen.has(slug)) return;
    seen.add(slug);

    results.push({
      id: slug,
      title: cleanTitle(title),
      poster: img,
      type: 'anime',
      animeType: animeType || (category === 'anime' ? 'Movie' : ''),
      releaseDate: animeType || (category === 'episodes' ? 'حلقة جديدة' : 'أنمي'),
      rating,
      _category: category,
      _url: link,
    });
  });

  return results;
}

function parseHomeSlider(html) {
  const $ = load(html);
  const subtitled = [];
  const dubbed = [];
  const seen = new Set();

  $('.cntn-poster-caros').each((i, el) => {
    const outer = $(el).parent();
    const link = outer.attr('href') || outer.find('a').first().attr('href') || '';
    const title = $(el).find('h2, h3').first().text().trim();
    if (!link || !title) return;

    const urlMatch = link.match(/\/(series|seasons|anime|seriesDubbed|seasonsDubbed)\/([^/]+)\/?$/);
    if (!urlMatch) return;

    const category = urlMatch[1];
    const slug = safeDecode(urlMatch[2]);
    if (seen.has(slug)) return;
    seen.add(slug);

    const rawImg = outer.find('img').first().attr('src') || $(el).find('img').first().attr('src') || '';
    const img = upgradePoster(rawImg);
    const animeType = $(el).find('.poster-type, span').first().text().trim() || 'TV';

    const item = {
      id: slug,
      title: cleanTitle(title),
      poster: img,
      type: 'anime',
      animeType,
      releaseDate: animeType,
      rating: null,
      _category: category,
      _url: link,
    };

    if (category.includes('Dubbed')) {
      dubbed.push(item);
    } else {
      subtitled.push(item);
    }
  });

  return [...subtitled, ...dubbed];
}

// ==========================================
// HOME PAGE CACHE
// ==========================================
async function _fetchHomePage() {
  const now = Date.now();
  if (_homeCache.data && (now - _homeCache.timestamp) < CACHE_TTL) {
    return _homeCache.data;
  }
  const { data } = await fetchHtml(BASE_URL);
  const parsed = {
    slider: parseHomeSlider(data),
    cards: parseCardGrid(data),
  };
  _homeCache = { data: parsed, timestamp: now };
  return parsed;
}

// ==========================================
// PUBLIC API: fetchTrending
// ==========================================
export async function fetchTrending() {
  try {
    const { slider, cards } = await _fetchHomePage();
    const seen = new Set();
    const combined = [];

    // Featured slider first (actual trending series/seasons), then homepage series & anime movies
    const sources = [
      ...slider,
      ...cards.filter(c => ['series', 'seasons', 'anime'].includes(c._category)),
    ];

    for (const item of sources) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
      if (combined.length >= 16) break;
    }

    return combined.length > 0 ? combined : cards.slice(0, 15);
  } catch (err) {
    console.error('Trending Error:', err.message);
    throw err;
  }
}

// ==========================================
// PUBLIC API: fetchPopular (paginated /series/)
// ==========================================
export async function fetchPopular(page = 1) {
  const pageNum = Math.max(1, Number(page) || 1);
  const now = Date.now();
  if (popularCache.has(pageNum)) {
    const cached = popularCache.get(pageNum);
    if (now - cached.timestamp < CACHE_TTL) return cached.data;
  }

  try {
    const url = pageNum > 1 ? `${BASE_URL}/series/page/${pageNum}/` : `${BASE_URL}/series/`;
    const { data } = await fetchHtml(url);
    const results = parseCardGrid(data);
    setBoundedCache(popularCache, pageNum, { data: results, timestamp: now }, MAX_POPULAR_CACHE);
    return results;
  } catch (err) {
    if (err.response?.status === 404 && pageNum > 1) {
      return [];
    }
    console.error('Popular Error:', err.message);
    // Fallback to homepage series if /series/ fails
    if (pageNum === 1) {
      try {
        const { cards } = await _fetchHomePage();
        const series = cards.filter(c => ['series', 'anime'].includes(c._category));
        return series.length > 0 ? series : cards.slice(0, 15);
      } catch {
        // rethrow original
      }
    }
    throw err;
  }
}

// ==========================================
// PUBLIC API: fetchLatestEpisodes
// ==========================================
export async function fetchLatestEpisodes() {
  try {
    const { cards } = await _fetchHomePage();
    const eps = cards.filter(r => r._category === 'episodes');
    return eps.length > 0 ? eps.slice(0, 24) : cards.slice(0, 15);
  } catch (err) {
    console.error('Latest Episodes Error:', err.message);
    throw err;
  }
}

// ==========================================
// PUBLIC API: search (paginated)
// ==========================================
export async function search(query, page = 1) {
  if (!query || typeof query !== 'string' || !query.trim()) return [];
  const cleanQuery = query.trim().slice(0, 200);
  const pageNum = Math.min(500, Math.max(1, Number(page) || 1));
  try {
    const url = pageNum > 1
      ? `${BASE_URL}/page/${pageNum}/?s=${encodeURIComponent(cleanQuery)}`
      : `${BASE_URL}/?s=${encodeURIComponent(cleanQuery)}`;
    const { data } = await fetchHtml(url);
    return parseCardGrid(data);
  } catch (err) {
    if (err.response?.status === 404 && pageNum > 1) return [];
    console.error('Search Error:', err.message);
    throw err;
  }
}

// ==========================================
// PUBLIC API: discover (by /series-cats/ genre)
// ==========================================
export async function discover(category, slugString, page = 1) {
  if (!slugString || typeof slugString !== 'string') return [];
  const pageNum = Math.min(500, Math.max(1, Number(page) || 1));
  try {
    const cleanSlug = encodeURIComponent(safeDecode(slugString.slice(0, 150)));
    let url = `${BASE_URL}/series-cats/${cleanSlug}/`;
    if (pageNum > 1) url += `page/${pageNum}/`;
    const { data } = await fetchHtml(url);
    return parseCardGrid(data);
  } catch (err) {
    if (err.response?.status === 404) return [];
    console.error('Discover Error:', err.message);
    throw err;
  }
}

// ==========================================
// SEASON EPISODE EXTRACTION & PAGINATION (?epp=)
// ==========================================
function parseEpisodesFromPage(html) {
  const $ = load(html);
  const episodes = [];
  const seen = new Set();

  $('a').each((i, el) => {
    const href = $(el).attr('href') || '';
    const epMatch = href.match(/\/(episodes|episodesDubbed)\/([^/]+)\/?$/);
    if (!epMatch) return;

    const text = $(el).text().trim();
    if (text.length <= 3 || text === 'مشاهدة الحلقة') return;

    const epSlug = safeDecode(epMatch[2]);
    if (seen.has(epSlug)) return;
    seen.add(epSlug);

    const epNum = extractEpisodeNumber(text, epSlug, episodes.length + 1);
    episodes.push({
      episodeNumber: epNum,
      id: epSlug,
      title: text,
      url: href,
      isDubbed: epMatch[1] === 'episodesDubbed',
    });
  });

  // Detect ?epp= pagination
  let maxListedPage = 1;
  let hasNextPage = false;
  $('a[href*="epp="]').each((i, el) => {
    const href = $(el).attr('href') || '';
    const cls = $(el).attr('class') || '';
    const m = href.match(/[?&]epp=(\d+)/);
    if (m) {
      const p = parseInt(m[1], 10);
      if (p > maxListedPage) maxListedPage = p;
    }
    if (cls.includes('next-page') || $(el).text().trim() === '›') {
      hasNextPage = true;
    }
  });

  return { episodes, maxListedPage, hasNextPage };
}

async function fetchSeasonWithPagination(seasonUrl, initialHtml = null, maxAutoPages = 5) {
  const cleanSeasonUrl = seasonUrl.split('?')[0];
  let html = initialHtml;
  if (!html) {
    const resp = await axios.get(cleanSeasonUrl, { headers: DEFAULT_HEADERS, timeout: 15000 });
    html = resp.data;
  }

  const page1 = parseEpisodesFromPage(html);
  const allEps = [...page1.episodes];
  const seenIds = new Set(allEps.map(e => e.id));

  let hasMoreEpisodes = false;
  let nextEppPage = null;

  if (page1.hasNextPage || page1.maxListedPage > 1) {
    const pagesToFetch = [];
    const upperBound = page1.hasNextPage
      ? Math.max(page1.maxListedPage, maxAutoPages)
      : page1.maxListedPage;
    const targetEnd = Math.min(upperBound, maxAutoPages);

    for (let p = 2; p <= targetEnd; p++) {
      pagesToFetch.push(p);
    }

    if (pagesToFetch.length > 0) {
      const results = await Promise.allSettled(
        pagesToFetch.map(p =>
          axios.get(`${cleanSeasonUrl}?epp=${p}`, { headers: DEFAULT_HEADERS, timeout: 12000 })
            .then(r => ({ page: p, parsed: parseEpisodesFromPage(r.data) }))
        )
      );

      let lastSuccessful = null;
      for (const res of results) {
        if (res.status === 'fulfilled' && res.value.parsed.episodes.length > 0) {
          lastSuccessful = res.value;
          for (const ep of res.value.parsed.episodes) {
            if (!seenIds.has(ep.id)) {
              seenIds.add(ep.id);
              allEps.push(ep);
            }
          }
        }
      }

      if (lastSuccessful && lastSuccessful.parsed.hasNextPage) {
        hasMoreEpisodes = true;
        nextEppPage = lastSuccessful.page + 1;
      }
    }
  }

  allEps.sort((a, b) => a.episodeNumber - b.episodeNumber);
  return {
    episodes: allEps,
    hasMoreEpisodes,
    nextEppPage,
    seasonUrl: cleanSeasonUrl,
  };
}

// ==========================================
// PUBLIC API: fetchSeasonEpisodes (load extra ?epp= pages on demand)
// ==========================================
export function validateSeasonUrl(seasonUrl) {
  if (!seasonUrl || typeof seasonUrl !== 'string') return null;
  try {
    const parsed = new URL(seasonUrl);
    if (parsed.origin !== BASE_URL) return null;
    if (parsed.username || parsed.password) return null;
    if (!/^\/(seasons|seasonsDubbed|series|seriesDubbed)\/[^/]+\/?$/.test(parsed.pathname)) {
      return null;
    }
    return `${BASE_URL}${parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`}`;
  } catch {
    return null;
  }
}

export async function fetchSeasonEpisodes(seasonUrl, startPage = 1) {
  const cleanUrl = validateSeasonUrl(seasonUrl);
  if (!cleanUrl) {
    throw new Error('Invalid season URL');
  }
  const start = Math.min(500, Math.max(1, Number(startPage) || 1));
  // Fetch up to 3 pages (60 episodes) per load-more click in parallel
  const pages = [start, start + 1, start + 2];
  const results = await Promise.allSettled(
    pages.map(p =>
      fetchHtml(p > 1 ? `${cleanUrl}?epp=${p}` : cleanUrl, { timeout: 12000 })
        .then(r => ({ page: p, parsed: parseEpisodesFromPage(r.data) }))
    )
  );

  const episodes = [];
  const seen = new Set();
  let lastSuccessful = null;

  for (const res of results) {
    if (res.status === 'fulfilled' && res.value.parsed.episodes.length > 0) {
      lastSuccessful = res.value;
      for (const ep of res.value.parsed.episodes) {
        if (!seen.has(ep.id)) {
          seen.add(ep.id);
          episodes.push(ep);
        }
      }
    }
  }

  episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  return {
    episodes,
    hasMoreEpisodes: Boolean(lastSuccessful?.parsed?.hasNextPage),
    nextEppPage: lastSuccessful?.parsed?.hasNextPage ? lastSuccessful.page + 1 : null,
  };
}

// ==========================================
// PUBLIC API: getDetails
// ==========================================
export async function getDetails(slug, _depth = 0) {
  if (!slug || typeof slug !== 'string' || slug.length > 300) {
    throw new Error('Invalid anime slug');
  }
  const cleanSlug = safeDecode(slug.trim());
  if (!cleanSlug || cleanSlug.includes('/') || cleanSlug.includes('\\') || cleanSlug === '.' || cleanSlug === '..') {
    throw new Error('Invalid anime slug');
  }
  if (detailsCache.has(cleanSlug)) {
    const cached = detailsCache.get(cleanSlug);
    if (Date.now() - cached.timestamp < CACHE_TTL) return cached.data;
    detailsCache.delete(cleanSlug);
  }

  try {
    const encodedSlug = encodeURIComponent(cleanSlug);
    let data = null;
    let detailUrl = '';
    let matchedPrefix = '';

    for (const prefix of ['series', 'seasons', 'anime', 'seriesDubbed', 'seasonsDubbed', 'episodes', 'episodesDubbed']) {
      try {
        detailUrl = `${BASE_URL}/${prefix}/${encodedSlug}/`;
        const resp = await axios.get(detailUrl, { headers: DEFAULT_HEADERS, timeout: 15000 });
        data = resp.data;
        matchedPrefix = prefix;
        break;
      } catch (e) {
        if (e.response?.status !== 404) throw e;
      }
    }

    if (!data) {
      // Slug didn't match any direct URL — fall back to searching shahiid
      if (_depth < 2) {
        const searchTerms = cleanSlug
          .replace(/-/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .split(' ')
          .filter(w => w.length > 2)
          .slice(0, 4)
          .join(' ');

        if (searchTerms.length > 2) {
          try {
            const searchResults = await search(searchTerms, 1);
            const bestResult = searchResults.find(r => r._category === 'series') ||
                               searchResults.find(r => r._category === 'seasons') ||
                               searchResults.find(r => r._category === 'anime') ||
                               searchResults.find(r => ['seriesDubbed', 'seasonsDubbed'].includes(r._category)) ||
                               searchResults[0];

            if (bestResult && bestResult.id !== cleanSlug) {
              return getDetails(bestResult.id, _depth + 1);
            }
          } catch (searchErr) {
            console.error('Search fallback failed:', searchErr.message);
          }
        }
      }
      throw new Error('Anime not found');
    }

    // If we landed on an episode page, resolve its parent season/series and retain requestedEpisode
    if (matchedPrefix === 'episodes' || matchedPrefix === 'episodesDubbed') {
      const $ep = load(data);
      const epHeading = $ep('h1').first().text().trim();
      const candidateLinks = [];

      $ep('a').each((i, el) => {
        const href = $ep(el).attr('href') || '';
        const match = href.match(/\/(series|seasons|anime|seriesDubbed|seasonsDubbed)\/([^/]+)\/?$/);
        if (match && match[2] && !href.includes('series_years') && !href.includes('myanimelist')) {
          candidateLinks.push({ href, category: match[1], slug: safeDecode(match[2]) });
        }
      });

      if (candidateLinks.length > 0 && _depth < 2) {
        const isDubbed = matchedPrefix === 'episodesDubbed';
        const preferred = (isDubbed
          ? (candidateLinks.find(c => c.category === 'seasonsDubbed') || candidateLinks.find(c => c.category === 'seriesDubbed'))
          : (candidateLinks.find(c => c.category === 'seasons') || candidateLinks.find(c => c.category === 'series')))
          || candidateLinks.find(c => c.category === 'seasons')
          || candidateLinks.find(c => c.category === 'series')
          || candidateLinks[0];

        const parentDetails = { ...(await getDetails(preferred.slug, _depth + 1)) };
        const reqEpNum = extractEpisodeNumber(epHeading, cleanSlug, null);

        if (reqEpNum) {
          parentDetails.requestedEpisode = reqEpNum;
          parentDetails.requestedEpisodeSlug = cleanSlug;

          // Ensure requested episode exists in season 1 episodes even for long-running anime (e.g. One Piece ep 1150)
          if (parentDetails.seasons && parentDetails.seasons.length > 0) {
            const s0 = parentDetails.seasons[0];
            if (!s0.episodes.some(e => e.episodeNumber === reqEpNum)) {
              parentDetails.seasons = [
                {
                  ...s0,
                  episodes: [...s0.episodes, { episodeNumber: reqEpNum, id: cleanSlug, url: detailUrl, isDubbed }]
                    .sort((a, b) => a.episodeNumber - b.episodeNumber),
                },
                ...parentDetails.seasons.slice(1),
              ];
            }
          }
        }
        return parentDetails;
      }
      throw new Error('Anime not found');
    }

    const $ = load(data);

    // Title
    const rawTitle = $('h1').first().text().trim();
    const title = cleanTitle(rawTitle);

    // Poster (prefer single-movie header image, upgraded to full resolution)
    let rawPoster = $('.head-single-movie img.wp-post-image').first().attr('src')
      || $('.head-single-movie img').first().attr('src')
      || '';
    if (!rawPoster) {
      $('img.wp-post-image').each((i, el) => {
        if (rawPoster) return;
        const alt = ($(el).attr('alt') || '').toLowerCase();
        const src = $(el).attr('src') || '';
        if (alt.includes(cleanSlug.split('-')[0].toLowerCase()) || i === 0) {
          rawPoster = src;
        }
      });
    }
    if (!rawPoster) {
      rawPoster = $('img.wp-post-image').first().attr('src') || '';
    }
    const poster = upgradePoster(rawPoster);

    // Info fields
    const info = {};
    $('span, li').each((i, el) => {
      const text = $(el).text().trim();
      if (text.length > 80) return;
      if (text.includes('النوع :')) info.type = text.split(':').pop().trim();
      if (text.includes('السنة :')) info.year = text.split(':').pop().trim();
      if (text.includes('الاستوديو:')) info.studio = text.split(':').pop().trim();
      if (text.includes('حالة')) info.status = text.split(':').pop().trim();
      if (text.includes('الدولة')) info.country = text.split(':').pop().trim();
    });
    if (!info.year) info.year = $('a[href*="/series_years/"]').first().text().trim() || undefined;
    if (!info.type) info.type = $('a[href*="/content-type/"]').first().text().trim() || undefined;
    if (!info.studio) {
      const studios = $('a[href*="/studio/"]').map((i, el) => $(el).text().trim()).get().filter(Boolean);
      if (studios.length) info.studio = studios.join('، ');
    }

    // Real Arabic story / synopsis from .head-s-story
    let overview = $('.head-s-story').first().text().replace(/\s+/g, ' ').trim();
    if (!overview || overview.length < 15) {
      overview = $('meta[name="description"]').attr('content')?.trim() || '';
    }
    if (!overview) {
      overview = `${title}${info.type ? ` - ${info.type}` : ''}${info.year ? ` (${info.year})` : ''}`.trim();
    }

    // Genres from /series-cats/
    const genres = [];
    $('a[href*="/series-cats/"], a[href*="/genre/"]').each((i, el) => {
      const g = $(el).text().trim();
      if (g && !genres.includes(g) && g.length > 1) genres.push(g);
    });

    // Check for season cards (on /series/ pages) and direct episode links (on /seasons/ pages)
    const seasons = [];
    const seasonCards = [];
    $('.one-poster').each((i, el) => {
      const cardLink = $(el).find('a').first().attr('href') || '';
      if (cardLink.includes('/seasons/') || cardLink.includes('/seasonsDubbed/')) {
        const cardTitle = cleanTitle($(el).find('h2 a, h3 a').first().text().trim() || $(el).find('h2, h3').first().text().trim());
        if (!seasonCards.some(sc => sc.url === cardLink)) {
          seasonCards.push({ url: cardLink, title: cardTitle });
        }
      }
    });

    const directPageParsed = parseEpisodesFromPage(data);
    let isMovie = false;

    if (directPageParsed.episodes.length > 0) {
      // Season page with direct episode links (auto-fetch up to 5 ?epp= pages = 100 eps)
      const seasonData = await fetchSeasonWithPagination(detailUrl, data, 5);
      seasons.push({
        seasonNumber: 1,
        seasonTitle: title,
        seasonUrl: seasonData.seasonUrl,
        hasMoreEpisodes: seasonData.hasMoreEpisodes,
        nextEppPage: seasonData.nextEppPage,
        episodes: seasonData.episodes,
      });
    } else if (seasonCards.length > 0) {
      // Series page listing season cards — fetch up to 6 seasons in parallel
      const autoPagesPerSeason = seasonCards.length === 1 ? 5 : 2;
      const cardsToFetch = seasonCards.slice(0, 6);
      const fetchedSeasons = await Promise.allSettled(
        cardsToFetch.map(sc => fetchSeasonWithPagination(sc.url, null, autoPagesPerSeason))
      );

      fetchedSeasons.forEach((res, idx) => {
        const sc = cardsToFetch[idx];
        if (res.status === 'fulfilled') {
          seasons.push({
            seasonNumber: idx + 1,
            seasonTitle: sc.title || `الموسم ${idx + 1}`,
            seasonUrl: res.value.seasonUrl,
            hasMoreEpisodes: res.value.hasMoreEpisodes,
            nextEppPage: res.value.nextEppPage,
            episodes: res.value.episodes,
          });
        } else {
          seasons.push({
            seasonNumber: idx + 1,
            seasonTitle: sc.title || `الموسم ${idx + 1}`,
            seasonUrl: sc.url,
            hasMoreEpisodes: true,
            nextEppPage: 1,
            episodes: [],
          });
        }
      });

      // Any additional seasons beyond 6 can be loaded on demand
      for (let si = 6; si < seasonCards.length; si++) {
        seasons.push({
          seasonNumber: si + 1,
          seasonTitle: seasonCards[si].title || `الموسم ${si + 1}`,
          seasonUrl: seasonCards[si].url,
          hasMoreEpisodes: true,
          nextEppPage: 1,
          episodes: [],
        });
      }
    } else if (matchedPrefix === 'anime' || $('iframe').length > 0 || $('.buttosn, [data-serv]').length > 0) {
      // Movie / single-video page (/anime/...)
      isMovie = true;
      seasons.push({
        seasonNumber: 1,
        seasonTitle: 'الفيلم',
        seasonUrl: detailUrl,
        hasMoreEpisodes: false,
        nextEppPage: null,
        episodes: [{
          episodeNumber: 1,
          id: cleanSlug,
          title,
          url: detailUrl,
          isMovie: true,
        }],
      });
    }

    const result = {
      id: cleanSlug,
      title,
      poster,
      backdrop: poster,
      overview,
      type: 'anime',
      isMovie,
      animeType: info.type || (isMovie ? 'Movie' : 'TV'),
      genres,
      rating: info.type || null,
      year: info.year || null,
      releaseDate: info.year || info.type || '',
      studio: info.studio || null,
      status: info.status || null,
      seasons,
    };

    setBoundedCache(detailsCache, cleanSlug, { data: result, timestamp: Date.now() }, MAX_DETAILS_CACHE);
    return result;
  } catch (err) {
    console.error('Details Error:', err.message);
    throw new Error('Failed to scrape anime details.');
  }
}

// ==========================================
// PUBLIC API: resolveLauncherStream
// ==========================================
function labelServerName(embedUrl, rawBtnName = '', index = 0) {
  const lowerUrl = embedUrl.toLowerCase();
  if (lowerUrl.includes('share4max.com/e/')) return 'Leech';
  if (lowerUrl.includes('share4max')) return 'Share4Max';
  if (lowerUrl.includes('leech.megamax')) return 'Leech';
  if (lowerUrl.includes('megamax')) return 'MegaMax';
  if (lowerUrl.includes('mega.nz')) return 'Mega';
  if (lowerUrl.includes('dood')) return 'DoodStream';
  if (lowerUrl.includes('videa')) return 'Videa';
  if (lowerUrl.includes('voe')) return 'Voe';
  if (lowerUrl.includes('ok.ru')) return 'OK.ru';
  if (lowerUrl.includes('turbo')) return 'TurboViplay';
  if (lowerUrl.includes('mp4upload')) return 'MP4Upload';
  if (lowerUrl.includes('uqload')) return 'Uqload';
  if (lowerUrl.includes('streamwish') || lowerUrl.includes('filemoon')) return 'StreamWish';
  if (rawBtnName) return rawBtnName;
  return `Server ${index + 1}`;
}

export async function resolveLauncherStream({ id, episode }) {
  const safeId = typeof id === 'string' ? id.trim().slice(0, 300) : '';
  const safeEpisode = episode !== undefined && episode !== null ? String(episode).trim().slice(0, 300) : '';
  const candidateUrls = [];
  if (safeEpisode && !/^\d+$/.test(safeEpisode)) {
    const encEp = encodeSlug(safeEpisode);
    candidateUrls.push(
      `${BASE_URL}/episodes/${encEp}/`,
      `${BASE_URL}/episodesDubbed/${encEp}/`,
      `${BASE_URL}/anime/${encEp}/`
    );
  } else if (safeId) {
    const encId = encodeSlug(safeId);
    if (safeEpisode) {
      candidateUrls.push(
        `${BASE_URL}/episodes/${encId}-ep-${safeEpisode}/`,
        `${BASE_URL}/episodesDubbed/${encId}-ep-${safeEpisode}/`
      );
    }
    candidateUrls.push(
      `${BASE_URL}/anime/${encId}/`,
      `${BASE_URL}/episodes/${encId}/`
    );
  }

  let data = null;
  let pageUrl = '';
  for (const url of candidateUrls) {
    try {
      const resp = await axios.get(url, { headers: DEFAULT_HEADERS, timeout: 15000 });
      data = resp.data;
      pageUrl = url;
      break;
    } catch (e) {
      if (e.response?.status !== 404) throw e;
    }
  }

  if (!data) throw new Error('Episode page not found');

  const $ = load(data);
  const serverEntries = []; // { name, url }
  const seenUrls = new Set();

  const addServer = (rawUrl, btnName = '') => {
    const norm = normalizeEmbedUrl(rawUrl);
    if (!norm || seenUrls.has(norm)) return;
    seenUrls.add(norm);
    serverEntries.push({
      name: labelServerName(norm, btnName, serverEntries.length),
      url: norm,
      quality: 'Auto',
    });
  };

  // 1. Collect default iframe(s) on the page
  $('iframe').each((i, el) => {
    addServer($(el).attr('src'));
  });

  // 2. Collect all server buttons (.buttosn, [data-serv], [data-frameserver])
  const ajaxButtons = [];
  const legacyButtons = [];

  $('.buttosn, [data-serv], [data-frameserver]').each((i, el) => {
    const name = $(el).text().trim();
    const post = $(el).attr('data-post') || '';
    const serverId = $(el).attr('data-server-id') || '';
    const serv = $(el).attr('data-serv') || '';
    const isFilm = $(el).attr('data-is_film') || '';
    const frameserver = $(el).attr('data-frameserver') || '';

    // Movie pages put the full <iframe src="..."> directly in data-frameserver!
    if (frameserver && frameserver.includes('<iframe')) {
      const $f = load(frameserver);
      const src = $f('iframe').attr('src');
      if (src) addServer(src, name);
      return;
    }

    // New episode pages use GET admin-ajax.php?action=codecanal_ajax_request&post=...&server_id=...&serv=...
    if (post && (serverId || serv)) {
      ajaxButtons.push({ name, post, serverId, serv, isFilm });
    } else if (frameserver && name) {
      legacyButtons.push({ name, frameserver: frameserver.replace(/["']/g, ''), serv });
    }
  });

  // 3. Resolve all AJAX server buttons in PARALLEL for fast loading
  if (ajaxButtons.length > 0) {
    const ajaxUrl = `${BASE_URL}/wp-admin/admin-ajax.php`;
    const settled = await Promise.allSettled(
      ajaxButtons.map(async (btn) => {
        const { data: ajaxData } = await axios.get(ajaxUrl, {
          params: {
            action: 'codecanal_ajax_request',
            post: btn.post,
            server_id: btn.serverId,
            is_film: btn.isFilm,
            serv: btn.serv,
          },
          headers: {
            ...DEFAULT_HEADERS,
            'X-Requested-With': 'XMLHttpRequest',
            'Referer': pageUrl,
          },
          timeout: 8000,
        });

        if (ajaxData && typeof ajaxData === 'string') {
          const $a = load(ajaxData);
          const iframeSrc = $a('iframe').attr('src');
          if (iframeSrc) return { src: iframeSrc, name: btn.name };
          // Fallback regex for raw URL in response
          const urlMatch = ajaxData.match(/(?:https?:)?\/\/[^\s"'<>]+/);
          if (urlMatch) return { src: urlMatch[0], name: btn.name };
        }
        return null;
      })
    );

    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value?.src) {
        addServer(res.value.src, res.value.name);
      }
    }
  }

  // 4. Legacy frameserver code patterns (fallback if any older pages still use raw IDs)
  for (const btn of legacyButtons) {
    const lower = btn.name.toLowerCase();
    if (lower.includes('megamax') || lower.includes('share')) {
      addServer(`https://share4max.com/iframe/${btn.frameserver}`, btn.name);
    } else if (lower.includes('videa')) {
      addServer(`https://videa.hu/player?v=${btn.frameserver}`, btn.name);
    } else if (lower.includes('turbo')) {
      addServer(`https://turboviplay.com/video/${btn.frameserver}`, btn.name);
    } else if (lower.includes('okru') || lower.includes('ok.ru')) {
      addServer(`https://ok.ru/videoembed/${btn.frameserver}`, btn.name);
    }
  }

  if (serverEntries.length === 0) throw new Error('No compatible servers');

  return {
    masterUrl: serverEntries[0].url,
    isEmbed: true,
    servers: serverEntries,
    subtitles: [],
  };
}
