const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const { JWT_SECRET, protect } = require('../middleware/auth');

const router = express.Router();

// Precomputed cost-12 bcrypt hash for constant-time dummy comparison when user does not exist
const DUMMY_BCRYPT_HASH = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewY5GyYIeWEHaSuO';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Rate limiters to prevent brute-force attacks
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 login attempts per window
  message: { message: 'عدد كبير جداً من محاولات تسجيل الدخول. حاول مرة أخرى بعد 15 دقيقة.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5, // 5 registration attempts per hour
  message: { message: 'عدد كبير جداً من محاولات إنشاء الحساب. حاول مرة أخرى لاحقاً.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const generateToken = (id) => jwt.sign({ id }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '7d' });

// POST /api/auth/register
router.post('/register', registerLimiter, async (req, res) => {
  const { username, email, password } = req.body || {};
  try {
    if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ message: 'جميع الحقول مطلوبة وبصيغة صحيحة' });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanUsername || !cleanEmail || !password) {
      return res.status(400).json({ message: 'جميع الحقول مطلوبة' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ message: 'كلمة المرور يجب أن تكون بين 6 و 128 حرفاً' });
    }
    if (cleanUsername.length < 3 || cleanUsername.length > 30) {
      return res.status(400).json({ message: 'اسم المستخدم يجب أن يكون بين 3 و 30 حرفاً' });
    }
    if (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      return res.status(400).json({ message: 'البريد الإلكتروني غير صالح' });
    }

    const exists = await User.findOne({
      $or: [{ username: cleanUsername }, { email: cleanEmail }]
    });
    if (exists) return res.status(400).json({ message: 'المستخدم موجود بالفعل' });

    const user = await User.create({
      username: cleanUsername,
      email: cleanEmail,
      password
    });

    const token = generateToken(user._id.toString());

    res.status(201).json({
      _id: user._id,
      username: user.username,
      email: user.email,
      role: user.role,
      token
    });
  } catch (err) {
    console.error('Registration Error:', err.message);
    if (err.name === 'ValidationError' || err.code === 11000) {
      return res.status(400).json({ message: 'فشل التحقق من البيانات أو الحساب موجود بالفعل' });
    }
    res.status(500).json({ message: 'حدث خطأ في السيرفر أثناء التسجيل' });
  }
});

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  try {
    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ message: 'اسم المستخدم وكلمة المرور مطلوبان' });
    }

    const cleanIdentifier = username.trim();
    if (!cleanIdentifier || !password || cleanIdentifier.length > 254 || password.length > 128) {
      return res.status(400).json({ message: 'اسم المستخدم وكلمة المرور مطلوبان' });
    }

    const user = await User.findOne({
      $or: [
        { username: cleanIdentifier },
        { email: cleanIdentifier.toLowerCase() }
      ]
    });

    if (!user) {
      // Constant-time dummy hash check to prevent timing-based username enumeration
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return res.status(401).json({ message: 'بيانات الدخول غير صحيحة' });
    }

    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({ message: 'بيانات الدخول غير صحيحة' });
    }

    const token = generateToken(user._id.toString());

    res.json({
      _id: user._id,
      username: user.username,
      email: user.email,
      role: user.role,
      token
    });
  } catch (err) {
    console.error('Login Error:', err.message);
    res.status(500).json({ message: 'حدث خطأ في السيرفر أثناء تسجيل الدخول' });
  }
});

// GET /api/auth/me
router.get('/me', protect, async (req, res) => {
  res.json({
    _id: req.user._id,
    username: req.user.username,
    email: req.user.email,
    role: req.user.role
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  res.status(200).json({ success: true, message: 'تم تسجيل الخروج بنجاح' });
});

module.exports = router;
