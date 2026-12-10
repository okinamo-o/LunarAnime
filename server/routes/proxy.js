const express = require('express');
const router = express.Router();
const axios = require('axios');

let scrapersPromise = import('../services/scrapers.mjs');

async function getScrapers() {
  return await scrapersPromise;
}

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1a1a2e"/>
      <stop offset="100%" stop-color="#0f0f1a"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <text x="200" y="290" fill="#6c6c8a" font-family="sans-serif" font-size="48" text-anchor="middle">🌙</text>
  <text x="200" y="340" fill="#8e8ea8" font-family="sans-serif" font-size="18" text-anchor="middle">LunarAnime</text>
</svg>`;

const DEAD_IMAGE_HOSTS = ['animelek.top', 'animelek.me', 'animelek.com'];

const ALLOWED_IMAGE_HOSTS = [
  'shahiid-anime.net',
  'wp.com',
  'myanimelist.net',
  'tmdb.org',
  'anime4up.rest',
  'anime4up.cam',
  'witanime.cyou',
  'witanime.day',
];

const SAFE_RASTER_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB

function asString(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sendFallbackImage(res) {
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).send(FALLBACK_SVG);
}

function isAllowedImageUrl(urlString) {
  try {
    const url = new URL(urlString);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    if (url.port && url.port !== '80' && url.port !== '443') return false;

    const rawHost = url.hostname.toLowerCase();
    const host = rawHost.replace(/^\[|\]$/g, '');

    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.includes(':') ||
      /^\d+$/.test(host) ||
      /^0x[0-9a-f]+$/i.test(host) ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
    ) {
      return false;
    }

    return ALLOWED_IMAGE_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

async function handleImageProxy(targetUrl, res) {
  if (!targetUrl) return sendFallbackImage(res);

  try {
    const parsedHost = new URL(targetUrl).hostname.toLowerCase();
    if (DEAD_IMAGE_HOSTS.some(h => parsedHost === h || parsedHost.endsWith(`.${h}`))) {
      return sendFallbackImage(res);
    }
  } catch {
    return sendFallbackImage(res);
  }

  if (!isAllowedImageUrl(targetUrl)) {
    return res.status(403).json({ error: 'Forbidden image host' });
  }

  try {
    const imgRes = await axios.get(targetUrl, {
      responseType: 'arraybuffer',
      timeout: 8000,
      maxContentLength: MAX_IMAGE_BYTES,
      maxBodyLength: MAX_IMAGE_BYTES,
      maxRedirects: 2,
      beforeRedirect: (options) => {
        const redirectUrl = options.href || `${options.protocol}//${options.hostname}${options.path || ''}`;
        if (!isAllowedImageUrl(redirectUrl)) {
          throw new Error('Blocked unsafe redirect target');
        }
      },
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://shahiid-anime.net/',
        'Accept': 'image/avif,image/webp,image/apng,image/png,image/jpeg,*/*;q=0.5'
      }
    });

    const rawContentType = (imgRes.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!SAFE_RASTER_IMAGE_TYPES.has(rawContentType)) {
      return sendFallbackImage(res);
    }

    res.setHeader('Content-Type', rawContentType);
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).send(Buffer.from(imgRes.data));
  } catch (imgErr) {
    console.warn('[Image Proxy] Fallback:', imgErr.message);
    return sendFallbackImage(res);
  }
}

// Support for Vercel-style ?action=... queries
router.get('/', async (req, res, next) => {
  const action = asString(req.query.action, 40);
  if (!action) return next();

  const q = asString(req.query.q, 200);
  const id = asString(req.query.id, 300);
  const episode = asString(req.query.episode, 300);
  const category = asString(req.query.category, 80);
  const slug = asString(req.query.slug, 150);
  const targetUrl = asString(req.query.url, 1000);
  const pageNum = Math.min(500, Math.max(1, parseInt(asString(req.query.page, 10), 10) || 1));

  try {
    const scrapers = await getScrapers();
    let result;
    switch (action) {
      case 'trending':
        result = await scrapers.fetchTrending();
        break;
      case 'latest-episodes':
        result = await scrapers.fetchLatestEpisodes();
        break;
      case 'popular':
        result = await scrapers.fetchPopular(pageNum);
        break;
      case 'search':
        result = await scrapers.search(q, pageNum);
        break;
      case 'details':
        if (!id) return res.status(400).json({ error: 'Missing id' });
        result = await scrapers.getDetails(id);
        break;
      case 'season-episodes':
        result = await scrapers.fetchSeasonEpisodes(targetUrl || id, pageNum);
        break;
      case 'discover':
        result = await scrapers.discover(category, slug, pageNum);
        break;
      case 'launcher':
        if (!id && !episode) return res.status(400).json({ error: 'Missing episode parameters' });
        result = await scrapers.resolveLauncherStream({ id, episode });
        break;
      case 'image':
        return handleImageProxy(targetUrl, res);
      default:
        return res.status(400).json({ error: 'Invalid action' });
    }
    res.json(result);
  } catch (err) {
    console.error(`[Express Proxy] Error (${action}):`, err.message);
    res.status(500).json({ error: 'Request failed' });
  }
});

// GET /api/proxy/trending
router.get(['/trending', '/anime/trending'], async (req, res) => {
  try {
    const scrapers = await getScrapers();
    const results = await scrapers.fetchTrending();
    res.json({ page: 1, results });
  } catch {
    res.status(500).json({ error: 'Failed to scrape trending' });
  }
});

// GET /api/proxy/popular/:type
router.get('/popular/:type', async (req, res) => {
  try {
    const pageNum = Math.min(500, Math.max(1, parseInt(asString(req.query.page, 10), 10) || 1));
    const scrapers = await getScrapers();
    const results = await scrapers.fetchPopular(pageNum);
    res.json({ page: pageNum, results });
  } catch {
    res.status(500).json({ error: 'Failed to scrape popular' });
  }
});

// GET /api/proxy/search?q=...
router.get('/search', async (req, res) => {
  try {
    const query = asString(req.query.q, 200);
    if (!query) return res.json({ page: 1, results: [] });
    const pageNum = Math.min(500, Math.max(1, parseInt(asString(req.query.page, 10), 10) || 1));
    const scrapers = await getScrapers();
    const items = await scrapers.search(query, pageNum);
    res.json({ page: pageNum, results: items.slice(0, 25) });
  } catch {
    res.status(500).json({ error: 'Failed to search' });
  }
});

// GET /api/proxy/details/anime/:id
router.get(['/details/:type/:id', '/details/anime/:id'], async (req, res) => {
  try {
    const id = asString(req.params.id, 300);
    if (!id) return res.status(400).json({ error: 'Invalid id' });
    const scrapers = await getScrapers();
    const details = await scrapers.getDetails(id);
    if (!details) return res.status(404).json({ error: 'Not found' });
    res.json(details);
  } catch {
    res.status(500).json({ error: 'Failed to scrape details' });
  }
});

// GET /api/proxy/launcher/anime/:id?season=1&episode=1
router.get('/launcher/:type/:id', async (req, res) => {
  try {
    const id = asString(req.params.id, 300);
    const episode = asString(req.query.episode, 300) || '1';
    const scrapers = await getScrapers();
    const data = await scrapers.resolveLauncherStream({ id, episode });
    res.json(data);
  } catch {
    res.status(502).json({ error: 'Failed to resolve launcher stream' });
  }
});

// Image proxy endpoint
router.get('/image', async (req, res) => {
  const imageUrl = asString(req.query.url, 1000);
  return handleImageProxy(imageUrl, res);
});

// GET /api/proxy/discover/:type
router.get('/discover/:type', async (req, res) => {
  const genre = asString(req.query.genre, 150);
  const pageNum = Math.min(500, Math.max(1, parseInt(asString(req.query.page, 10), 10) || 1));

  try {
    const scrapers = await getScrapers();
    const items = genre
      ? await scrapers.discover('anime-genre', genre, pageNum)
      : await scrapers.fetchPopular(pageNum);

    res.json({ results: items });
  } catch (error) {
    console.error('[Proxy] Discover Error:', error.message);
    res.status(500).json({ error: 'Failed to discover' });
  }
});

module.exports = router;
