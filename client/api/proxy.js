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

function sendFallbackImage(res) {
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
  return res.status(200).send(FALLBACK_SVG);
}

// Helper to validate URLs to prevent SSRF
function isValidUrl(urlString) {
  try {
    const url = new URL(urlString);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const hostname = url.hostname;
    if (
      hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' ||
      hostname.startsWith('10.') || hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') || hostname.endsWith('.internal') || hostname.endsWith('.local')
    ) return false;
    return true;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  const { action, q, id, episode, category, slug, page, url: targetUrl } = req.query;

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
        result = await scrapers.fetchPopular(Number(page) || 1);
        break;
      case 'search':
        result = await scrapers.search(q, Number(page) || 1);
        break;
      case 'details':
        result = await scrapers.getDetails(id);
        break;
      case 'season-episodes':
        result = await scrapers.fetchSeasonEpisodes(targetUrl || id, Number(page) || 1);
        break;
      case 'discover':
        result = await scrapers.discover(category, slug, Number(page) || 1);
        break;
      case 'launcher':
        result = await scrapers.resolveLauncherStream({ id, episode });
        break;
      case 'image': {
        if (!targetUrl) return sendFallbackImage(res);
        if (!isValidUrl(targetUrl)) return res.status(403).json({ error: 'Invalid or forbidden URL' });
        try {
          const parsedHost = new URL(targetUrl).hostname.toLowerCase();
          if (DEAD_IMAGE_HOSTS.some(h => parsedHost === h || parsedHost.endsWith(`.${h}`))) {
            return sendFallbackImage(res);
          }
          const imgRes = await axios.get(targetUrl, {
            responseType: 'arraybuffer',
            timeout: 8000,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Referer': 'https://shahiid-anime.net/',
              'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            }
          });
          const contentType = imgRes.headers['content-type'] || '';
          if (!contentType.startsWith('image/')) {
            return sendFallbackImage(res);
          }
          res.setHeader('Content-Type', contentType);
          res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400');
          return res.status(200).send(Buffer.from(imgRes.data));
        } catch (imgErr) {
          console.warn(`[Vercel Proxy] Image fallback for ${targetUrl}:`, imgErr.message);
          return sendFallbackImage(res);
        }
      }
      case 'subtitle': {
        if (!targetUrl) return res.status(400).json({ error: 'Missing url' });
        if (!isValidUrl(targetUrl)) return res.status(403).json({ error: 'Invalid or forbidden URL' });
        const subRes = await axios.get(targetUrl, {
          timeout: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        res.setHeader('Content-Type', 'text/vtt');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.send(subRes.data);
      }
      default:
        return res.status(400).json({ error: 'Invalid action' });
    }

    // Set CDN caching depending on the action to massively improve speed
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
    res.status(500).json({ error: err.message });
  }
}
