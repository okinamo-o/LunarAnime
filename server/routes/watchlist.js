const express = require('express');
const Watchlist = require('../models/Watchlist');
const { protect } = require('../middleware/auth');

const router = express.Router();

let scrapersPromise = import('../services/scrapers.mjs');
async function getScrapers() {
  return await scrapersPromise;
}

const LEGACY_POSTER_RE = /animelek|anime4up|witanime/i;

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
    // Heal up to 10 stale items in parallel with a tight 6s overall budget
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
              freshPoster = best.poster;
            }
          }
          it.posterPath = freshPoster;
          it.backdropPath = freshPoster;
          changed = true;
        } catch {
          // Clear dead legacy URL so we don't keep hammering dead domains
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
        // Merge watch history
        const existing = seenTitles.get(normTitle);
        const allEps = [...new Set([...(existing.watchedEpisodesList || []), ...(it.watchedEpisodesList || [])])].map(Number).filter(Number.isFinite).sort((a,b)=>a-b);
        existing.watchedEpisodesList = allEps;
        if (it.lastEpisode && (!existing.lastEpisode || it.lastEpisode > existing.lastEpisode)) {
            existing.lastEpisode = it.lastEpisode;
        }
        if (it.isSaved) existing.isSaved = true;
        // Prefer non-legacy poster if existing has a dead legacy poster
        if (isLegacyPoster(existing.posterPath) && it.posterPath && !isLegacyPoster(it.posterPath)) {
            existing.posterPath = it.posterPath;
            existing.backdropPath = it.backdropPath || it.posterPath;
        }
        changed = true;
      }
    }

    if (changed) {
      watchlist.items = uniqueItems;
    }

    // Self-heal stale animelek/anime4up/witanime poster URLs to fresh shahiid-anime posters
    const postersHealed = await healLegacyPosters(watchlist.items);
    if (changed || postersHealed) {
      await watchlist.save();
    }

    res.json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// POST /api/watchlist — add item
router.post('/', protect, async (req, res) => {
  const { animeId, title, posterPath, backdropPath, voteAverage, releaseDate } = req.body;
  try {
    let watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) {
      watchlist = new Watchlist({ userId: req.user._id, items: [] });
    }
    const cleanId = safeDecode(animeId);
    const existingItem = watchlist.items.find(i => sameAnimeId(i.animeId, cleanId));
    
    if (existingItem) {
      if (existingItem.isSaved) {
        return res.status(400).json({ message: 'Already in watchlist' });
      } else {
        existingItem.isSaved = true;
        if (posterPath && !isLegacyPoster(posterPath)) existingItem.posterPath = posterPath;
        if (backdropPath && !isLegacyPoster(backdropPath)) existingItem.backdropPath = backdropPath;
      }
    } else {
      watchlist.items.push({
        animeId: cleanId, mediaType: 'anime', title, posterPath, backdropPath, voteAverage, releaseDate,
        order: watchlist.items.length,
        isSaved: true
      });
    }

    // Deduplicate to fix any race conditions
    const uniqueItems = [];
    const seen = new Set();
    for (let i = watchlist.items.length - 1; i >= 0; i--) {
      const it = watchlist.items[i];
      const key = safeDecode(it.animeId);
      if (!seen.has(key)) {
        seen.add(key);
        uniqueItems.unshift(it);
      }
    }
    watchlist.items = uniqueItems;

    await watchlist.save();
    res.status(201).json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// DELETE /api/watchlist/:animeId — remove item
router.delete('/:animeId', protect, async (req, res) => {
  try {
    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const item = watchlist.items.find(i => sameAnimeId(i.animeId, req.params.animeId));
    if (item) {
      if (req.query.history === 'true') {
        // Remove from watch history
        item.watchedEpisodesList = [];
        item.lastEpisode = null;
        item.lastSeason = null;
        item.watched = false;
        
        if (!item.isSaved) {
          watchlist.items = watchlist.items.filter(i => !sameAnimeId(i.animeId, req.params.animeId));
        }
      } else {
        // Remove from Saved list
        item.isSaved = false;
        if (!item.watchedEpisodesList || item.watchedEpisodesList.length === 0) {
          watchlist.items = watchlist.items.filter(i => !sameAnimeId(i.animeId, req.params.animeId));
        }
      }

      // Deduplicate to fix any race conditions
      const uniqueItems = [];
      const seen = new Set();
      for (let i = watchlist.items.length - 1; i >= 0; i--) {
        const it = watchlist.items[i];
        const key = safeDecode(it.animeId);
        if (!seen.has(key)) {
          seen.add(key);
          uniqueItems.unshift(it);
        }
      }
      watchlist.items = uniqueItems;

      await watchlist.save();
    }
    res.json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PUT /api/watchlist/reorder — reorder items (drag-and-drop)
router.put('/reorder', protect, async (req, res) => {
  const { orderedIds } = req.body;
  try {
    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const reordered = orderedIds.map((id, index) => {
      const item = watchlist.items.id(id);
      if (item) item.order = index;
      return item;
    }).filter(Boolean);

    watchlist.items = reordered;
    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PUT /api/watchlist/toggle-watched/:animeId
router.put('/toggle-watched/:animeId', protect, async (req, res) => {
  try {
    const watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) return res.status(404).json({ message: 'Watchlist not found' });

    const item = watchlist.items.find(
      i => sameAnimeId(i.animeId, req.params.animeId)
    );
    if (!item) return res.status(404).json({ message: 'Item not found' });

    item.watched = !item.watched;
    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PUT /api/watchlist/progress/:animeId — update last watched progress
router.put('/progress/:animeId', protect, async (req, res) => {
  const { lastSeason, lastEpisode, title, posterPath, backdropPath, voteAverage, releaseDate } = req.body;
  try {
    let watchlist = await Watchlist.findOne({ userId: req.user._id });
    if (!watchlist) {
      watchlist = new Watchlist({ userId: req.user._id, items: [] });
    }

    const cleanId = safeDecode(req.params.animeId);
    let item = watchlist.items.find(
      i => sameAnimeId(i.animeId, cleanId)
    );
    
    if (!item) {
      // Auto-add if not in list (for watch history only)
      item = {
        animeId: cleanId,
        mediaType: 'anime',
        title: title || 'Unknown Title',
        posterPath,
        backdropPath,
        voteAverage,
        releaseDate,
        order: watchlist.items.length,
        isSaved: false // Crucial: don't mix into manually saved watchlist!
      };
      watchlist.items.push(item);
      item = watchlist.items[watchlist.items.length - 1];
    }

    if (lastSeason !== undefined) item.lastSeason = lastSeason;
    if (lastEpisode !== undefined) {
      const epNum = Number(lastEpisode);
      item.lastEpisode = epNum;
      
      // Initialize if null
      if (!item.watchedEpisodesList) item.watchedEpisodesList = [];
      
      // Deduplicate existing entries (self-healing for any previous bugs)
      let uniqueEps = [...new Set(item.watchedEpisodesList.map(Number).filter(Number.isFinite))];
      
      // Add new episode if not present
      if (!uniqueEps.includes(epNum)) {
        uniqueEps.push(epNum);
      }
      
      item.watchedEpisodesList = uniqueEps;
    }
    if (title) item.title = title;
    if (posterPath && !isLegacyPoster(posterPath)) item.posterPath = posterPath;
    if (backdropPath && !isLegacyPoster(backdropPath)) item.backdropPath = backdropPath;
    
    // Deduplicate to fix any race conditions
    const uniqueItems = [];
    const seen = new Set();
    for (let i = watchlist.items.length - 1; i >= 0; i--) {
      const it = watchlist.items[i];
      const key = safeDecode(it.animeId);
      if (!seen.has(key)) {
        seen.add(key);
        uniqueItems.unshift(it);
      }
    }
    watchlist.items = uniqueItems;

    await watchlist.save();
    res.json(watchlist.items);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

module.exports = router;
