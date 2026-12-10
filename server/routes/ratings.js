const express = require('express');
const Rating = require('../models/Rating');
const { protect } = require('../middleware/auth');

const router = express.Router();

function safeDecode(str) {
  try {
    return decodeURIComponent(String(str));
  } catch {
    return String(str);
  }
}

// GET /api/ratings/:animeId — get user's rating for a title
router.get('/:animeId', protect, async (req, res) => {
  try {
    const rawId = req.params.animeId;
    if (typeof rawId !== 'string' || !rawId.trim() || rawId.length > 300) {
      return res.status(400).json({ message: 'Invalid animeId' });
    }
    const cleanId = safeDecode(rawId.trim());
    const rating = await Rating.findOne({
      userId: req.user._id,
      animeId: cleanId
    });
    res.json(rating ? { rating: rating.rating } : { rating: null });
  } catch {
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/ratings — create or update rating
router.post('/', protect, async (req, res) => {
  const { animeId, rating } = req.body || {};

  if (typeof animeId !== 'string' || !animeId.trim() || animeId.length > 300) {
    return res.status(400).json({ message: 'Invalid animeId' });
  }
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 0 || rating > 10) {
    return res.status(400).json({ message: 'Rating must be a number between 0 and 10' });
  }

  const cleanId = safeDecode(animeId.trim());

  try {
    const existing = await Rating.findOne({ userId: req.user._id, animeId: cleanId });
    if (existing) {
      existing.rating = rating;
      await existing.save();
      return res.json(existing);
    }
    const newRating = await Rating.create({ userId: req.user._id, animeId: cleanId, rating });
    res.status(201).json(newRating);
  } catch (err) {
    console.error('Rating Error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
