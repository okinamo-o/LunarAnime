const express = require('express');
const Watchlist = require('../models/Watchlist');
const { protect } = require('../middleware/auth');

const router = express.Router();

let scrapersPromise = import('../services/scrapers.mjs');
async function getScrapers() {
  return await scrapersPromise;
}

const LEGACY_POSTER_RE = /animelek|anime4up|witanime/i;
const MAX_WATCHLIST_ITEMS = 500;
const MAX_EPISODES_PER_ITEM = 3000;

function safeDecode(str) {
  if (!str) return '';
  try {
    return decodeURIComponent(String(str));
  } catch {
    return String(str);
  }
}

function sameAnimeId(a, b) {
  if (!a || !b) return false;
  const sa = String(a);
  const sb = String(b);
  return sa === sb || safeDecode(sa) === safeDecode(sb);
}

function isLegacyPoster(url) {
  return typeof url === 'string' && LEGACY_POSTER_RE.test(url);
}

function sanitizeText(val, maxLen = 300) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sanitizeHttpUrl(val, maxLen = 1000) {
  if (typeof val !== 'string' || !val.trim()) return '';
  const trimmed = val.trim();
  if (trimmed.length > maxLen) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return trimmed;
  } catch {
    return '';
  }
}

function buildSearchTerm(item) {
  const title = (item.title || '')
    .replace(/أنمي|انمي|فيلم|مترجم[ةه]?|مدبلج[ةه]?|الموسم\s+\S+|الحلقة\s+\d+/g, ' ')
    .replace(/[^\p{L}\p{N}\s:.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (title.length >= 3) {
    return title.split(' ').slice(0, 5).join(' ');
  }
  return safeDecode(item.animeId)
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(w => w.length > 2)
    .slice(0, 4)
    .join(' ');
}

async function healLegacyPosters(items) {
  const staleItems = items.filter(it => isLegacyPoster(it.posterPath) || isLegacyPoster(it.backdropPath));
  if (staleItems.length === 0) return false;

  let changed = false;
  try {
    const scrapers = await getScrapers();
    const batch = staleItems.slice(0, 10);
    await Promise.race([
      Promise.allSettled(batch.map(async (it) => {
        try {
          const query = buildSearchTerm(it);
          let freshPoster = '';
          if (query.length >= 2) {
            const results = await scrapers.search(query, 1);
            const best = results.find(r => r._category === 'series' && r.poster) ||
                         results.find(r => r._category === 'seasons' && r.poster) ||
                         results.find(r => r._category === 'anime' && r.poster) ||
                         results.find(r => r.poster);
            if (best?.poster) {
              freshPoster = sanitizeHttpUrl(best.poster);
            }
          }
          it.posterPath = freshPoster;
          it.backdropPath = freshPoster;
          changed = true;
        } catch {
          it.posterPath = '';
          it.backdropPath = '';
          changed = true;
        }
      })),
      new Promise(resolve => setTimeout(resolve, 6000))
    ]);
  } catch (err) {
    console.warn('Poster self-heal skipped:', err.message);
  }
  return changed;
}

function deduplicateItemsById(items) {
  const uniqueItems = [];
  const seen = new Set();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const key = safeDecode(it.animeId);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueItems.unshift(it);
    }
  }
  return uniqueItems;
}

// GET /api/watchlist — get user's watchlist
router.get('/', protect, async (req, res) => {
  try {
    let watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.json([]);

    // Self-healing: Deduplicate by title to fix older corrupted items with episode-slugs
    let changed = false;
    const uniqueItems = [];
    const seenTitles = new Map();

    for (let i = watchlist.items.length - 1; i >= 0; i--) {
      const it = watchlist.items[i];
      const normTitle = (it.title || '').trim().toLowerCase();

      if (!seenTitles.has(normTitle)) {
        seenTitles.set(normTitle, it);
        uniqueItems.unshift(it);
      } else {
        const existing = seenTitles.get(normTitle);
        const allEps = [...new Set([...(existing.watchedEpisodesList || []), ...(it.watchedEpisodesList || [])])]
          .map(Number)
          .filter(Number.isFinite)
          .sort((a, b) => a - b)
          .slice(-MAX_EPISODES_PER_ITEM);
        existing.watchedEpisodesList = allEps;
        if (it.lastEpisode && (!existing.lastEpisode || it.lastEpisode > existing.lastEpisode)) {
          existing.lastEpisode = it.lastEpisode;
        }
        if (it.isSaved) existing.isSaved = true;
        if (isLegacyPoster(existing.posterPath) && it.posterPath && !isLegacyPoster(it.posterPath)) {
          existing.posterPath = sanitizeHttpUrl(it.posterPath);
          existing.backdropPath = sanitizeHttpUrl(it.backdropPath || it.posterPath);
        }
        changed = true;
      }
    }

    if (changed) {
      watchlist.items = uniqueItems;
    }

    const postersHealed = await healLegacyPosters(watchlist.items);
    if (changed || postersHealed) {
      await watchlist.save();
    }

    res.json(watchlist.items);
  } catch (err) {
    console.error('Watchlist GET Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/watchlist — add item
router.post('/', protect, async (req, res) => {
  const { animeId, title, posterPath, backdropPath, voteAverage, releaseDate } = req.body || {};
  try {
    const rawId = sanitizeText(animeId, 300);
    const cleanTitle = sanitizeText(title, 300);
    if (!rawId || !cleanTitle) {
      return res.status(400).json({ message: 'Invalid anime data' });
    }

    const cleanId = safeDecode(rawId);
    const safePoster = sanitizeHttpUrl(posterPath);
    const safeBackdrop = sanitizeHttpUrl(backdropPath) || safePoster;
    const safeVote = typeof voteAverage === 'number' && Number.isFinite(voteAverage)
      ? Math.min(10, Math.max(0, voteAverage))
      : 0;
    const safeRelease = sanitizeText(releaseDate, 50);

    let watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) {
      watchlist = new Watchlist({ userId: req.user._id, items: [] });
    }

    const existingItem = watchlist.items.find(i => sameAnimeId(i.animeId, cleanId));

    if (existingItem) {
      if (existingItem.isSaved) {
        return res.status(400).json({ message: 'Already in watchlist' });
      }
      existingItem.isSaved = true;
      if (safePoster && !isLegacyPoster(safePoster)) existingItem.posterPath = safePoster;
      if (safeBackdrop && !isLegacyPoster(safeBackdrop)) existingItem.backdropPath = safeBackdrop;
    } else {
      if (watchlist.items.length >= MAX_WATCHLIST_ITEMS) {
        return res.status(400).json({ message: 'Watchlist limit reached' });
      }
      watchlist.items.push({
        animeId: cleanId,
        mediaType: 'anime',
        title: cleanTitle,
        posterPath: safePoster,
        backdropPath: safeBackdrop,
        voteAverage: safeVote,
        releaseDate: safeRelease,
        order: watchlist.items.length,
        isSaved: true
      });
    }

    watchlist.items = deduplicateItemsById(watchlist.items);
    await watchlist.save();
    res.status(201).json(watchlist.items);
  } catch (err) {
    console.error('Watchlist POST Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/watchlist/:animeId — remove item
router.delete('/:animeId', protect, async (req, res) => {
  try {
    const paramId = sanitizeText(req.params.animeId, 300);
    if (!paramId) return res.status(400).json({ message: 'Invalid animeId' });

    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const item = watchlist.items.find(i => sameAnimeId(i.animeId, paramId));
    if (item) {
      if (req.query.history === 'true') {
        item.watchedEpisodesList = [];
        item.lastEpisode = null;
        item.lastSeason = null;
        item.watched = false;

        if (!item.isSaved) {
          watchlist.items = watchlist.items.filter(i => !sameAnimeId(i.animeId, paramId));
        }
      } else {
        item.isSaved = false;
        if (!item.watchedEpisodesList || item.watchedEpisodesList.length === 0) {
          watchlist.items = watchlist.items.filter(i => !sameAnimeId(i.animeId, paramId));
        }
      }

      watchlist.items = deduplicateItemsById(watchlist.items);
      await watchlist.save();
    }
    res.json(watchlist.items);
  } catch (err) {
    console.error('Watchlist DELETE Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/watchlist/reorder — reorder items without deleting omitted history entries
router.put('/reorder', protect, async (req, res) => {
  const { orderedIds } = req.body || {};
  if (!Array.isArray(orderedIds) || orderedIds.length > MAX_WATCHLIST_ITEMS) {
    return res.status(400).json({ message: 'Invalid orderedIds array' });
  }

  try {
    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const orderMap = new Map();
    orderedIds.forEach((id, idx) => {
      if (typeof id === 'string' && !orderMap.has(id)) {
        orderMap.set(id, idx);
      }
    });

    let nextOrder = orderMap.size;
    watchlist.items.forEach((item) => {
      const subId = item._id?.toString();
      if (subId && orderMap.has(subId)) {
        item.order = orderMap.get(subId);
      } else {
        item.order = nextOrder++;
      }
    });

    watchlist.items.sort((a, b) => (a.order || 0) - (b.order || 0));
    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    console.error('Watchlist Reorder Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/watchlist/toggle-watched/:animeId
router.put('/toggle-watched/:animeId', protect, async (req, res) => {
  try {
    const paramId = sanitizeText(req.params.animeId, 300);
    if (!paramId) return res.status(400).json({ message: 'Invalid animeId' });

    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const item = watchlist.items.find(i => sameAnimeId(i.animeId, paramId));
    if (!item) return res.status(404).json({ message: 'Item not found' });

    item.watched = !item.watched;
    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    console.error('Watchlist Toggle Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/watchlist/progress/:animeId — update last watched progress
router.put('/progress/:animeId', protect, async (req, res) => {
  const { lastSeason, lastEpisode, title, posterPath, backdropPath, voteAverage, releaseDate } = req.body || {};
  try {
    const paramId = sanitizeText(req.params.animeId, 300);
    if (!paramId) return res.status(400).json({ message: 'Invalid animeId' });

    let watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) {
      watchlist = new Watchlist({ userId: req.user._id, items: [] });
    }

    const cleanId = safeDecode(paramId);
    const cleanTitle = sanitizeText(title, 300);
    const safePoster = sanitizeHttpUrl(posterPath);
    const safeBackdrop = sanitizeHttpUrl(backdropPath) || safePoster;
    const safeVote = typeof voteAverage === 'number' && Number.isFinite(voteAverage)
      ? Math.min(10, Math.max(0, voteAverage))
      : 0;
    const safeRelease = sanitizeText(releaseDate, 50);

    let item = watchlist.items.find(i => sameAnimeId(i.animeId, cleanId));

    if (!item) {
      if (watchlist.items.length >= MAX_WATCHLIST_ITEMS) {
        // Evict oldest unsaved history item if possible; otherwise cap
        const unsavedIdx = watchlist.items.findIndex(i => !i.isSaved);
        if (unsavedIdx !== -1) {
          watchlist.items.splice(unsavedIdx, 1);
        } else {
          return res.status(400).json({ message: 'Watchlist limit reached' });
        }
      }
      watchlist.items.push({
        animeId: cleanId,
        mediaType: 'anime',
        title: cleanTitle || 'Unknown Title',
        posterPath: safePoster,
        backdropPath: safeBackdrop,
        voteAverage: safeVote,
        releaseDate: safeRelease,
        order: watchlist.items.length,
        isSaved: false
      });
      item = watchlist.items[watchlist.items.length - 1];
    }

    if (lastSeason !== undefined) {
      const sNum = Number(lastSeason);
      if (Number.isFinite(sNum) && sNum >= 1 && sNum <= 100) {
        item.lastSeason = Math.floor(sNum);
      }
    }

    if (lastEpisode !== undefined) {
      const epNum = Number(lastEpisode);
      if (Number.isFinite(epNum) && epNum >= 0 && epNum <= 20000) {
        item.lastEpisode = epNum;
        if (!item.watchedEpisodesList) item.watchedEpisodesList = [];
        let uniqueEps = [...new Set(item.watchedEpisodesList.map(Number).filter(Number.isFinite))];
        if (!uniqueEps.includes(epNum)) {
          uniqueEps.push(epNum);
        }
        if (uniqueEps.length > MAX_EPISODES_PER_ITEM) {
          uniqueEps = uniqueEps.slice(-MAX_EPISODES_PER_ITEM);
        }
        item.watchedEpisodesList = uniqueEps;
      }
    }

    if (cleanTitle) item.title = cleanTitle;
    if (safePoster && !isLegacyPoster(safePoster)) item.posterPath = safePoster;
    if (safeBackdrop && !isLegacyPoster(safeBackdrop)) item.backdropPath = safeBackdrop;

    watchlist.items = deduplicateItemsById(watchlist.items);
    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    console.error('Watchlist Progress Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
