const express = require('express');
const mongoose = require('mongoose');
const { protect, requireAdmin } = require('../middleware/auth');
const User = require('../models/User');
const Watchlist = require('../models/Watchlist');
const Rating = require('../models/Rating');

const router = express.Router();

// GET /api/admin/stats
router.get('/stats', protect, requireAdmin, async (req, res) => {
  try {
    const [userCount, watchlistCount, ratingCount] = await Promise.all([
      User.countDocuments(),
      Watchlist.countDocuments(),
      Rating.countDocuments()
    ]);

    res.json({
      success: true,
      data: {
        userCount,
        watchlistCount,
        ratingCount
      }
    });
  } catch (err) {
    console.error('Admin Stats Error:', err.message);
    res.status(500).json({ message: 'Failed to fetch admin stats' });
  }
});

// GET /api/admin/users
router.get('/users', protect, requireAdmin, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 100));

    const [users, total] = await Promise.all([
      User.find()
        .select('-password')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      User.countDocuments()
    ]);

    res.json({
      success: true,
      data: users,
      total,
      page,
      totalPages: Math.ceil(total / limit)
    });
  } catch (err) {
    console.error('Admin Users Error:', err.message);
    res.status(500).json({ message: 'Failed to fetch users' });
  }
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', protect, requireAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid user ID' });
    }
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot delete your own admin account' });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });

    if (user.role === 'admin') {
      return res.status(400).json({ message: 'Cannot delete another admin' });
    }

    await Promise.all([
      User.findByIdAndDelete(req.params.id),
      Watchlist.deleteMany({ userId: req.params.id }),
      Rating.deleteMany({ userId: req.params.id })
    ]);

    res.json({ success: true, message: 'User and their data deleted successfully' });
  } catch (err) {
    console.error('Admin Delete User Error:', err.message);
    res.status(500).json({ message: 'Failed to delete user' });
  }
});

module.exports = router;
