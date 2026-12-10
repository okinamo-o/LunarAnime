/* global Buffer */
import * as scrapers from './_lib/scrapers.js';
import axios from 'axios';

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

// Strict allowlist of legitimate anime poster hosts to prevent open-proxy & SSRF abuse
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
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
  return res.status(200).send(FALLBACK_SVG);
}

// Comprehensive SSRF & allowlist validator
export function isAllowedImageUrl(urlString) {
  try {
    const url = new URL(urlString);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    if (url.port && url.port !== '80' && url.port !== '443') return false;

    const rawHost = url.hostname.toLowerCase();
    const host = rawHost.replace(/^\[|\]$/g, '');

    // Reject IP literals (IPv4, IPv6, decimal/octal/hex IPs) & internal hostnames
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.includes(':') || // IPv6 literal
      /^\d+$/.test(host) || // single-integer IPv4
      /^0x[0-9a-f]+$/i.test(host) || // hex IPv4
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) // dotted IPv4 literal
    ) {
      return false;
    }

    return ALLOWED_IMAGE_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method && req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const action = asString(req.query?.action, 40);
  const q = asString(req.query?.q, 200);
  const id = asString(req.query?.id, 300);
  const episode = asString(req.query?.episode, 300);
  const category = asString(req.query?.category, 80);
  const slug = asString(req.query?.slug, 150);
  const targetUrl = asString(req.query?.url, 1000);
  const pageNum = Math.min(500, Math.max(1, parseInt(asString(req.query?.page, 10), 10) || 1));

  try {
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
      case 'image': {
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
          // Explicitly block image/svg+xml from upstream to prevent stored/proxied SVG XSS
          if (!SAFE_RASTER_IMAGE_TYPES.has(rawContentType)) {
            return sendFallbackImage(res);
          }

          res.setHeader('Content-Type', rawContentType);
          res.setHeader('Content-Security-Policy', "default-src 'none'");
          res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400');
          return res.status(200).send(Buffer.from(imgRes.data));
        } catch (imgErr) {
          console.warn('[Vercel Proxy] Image fallback:', imgErr.message);
          return sendFallbackImage(res);
        }
      }
      default:
        return res.status(400).json({ error: 'Invalid action' });
    }

    if (['trending', 'popular', 'latest-episodes'].includes(action)) {
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
    } else if (['details', 'season-episodes', 'discover', 'search'].includes(action)) {
      res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
    } else if (action === 'launcher') {
      res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=1200');
    }

    res.status(200).json(result);
  } catch (err) {
    console.error(`[Vercel Proxy] Error (${action}):`, err.message);
    res.status(500).json({ error: 'Request failed' });
  }
}
