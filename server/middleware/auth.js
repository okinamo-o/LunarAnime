const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('❌ FATAL: JWT_SECRET is not set in environment variables. Server cannot start securely.');
  console.error('   Create a .env file in the server directory with: JWT_SECRET=your_random_secret_here');
  process.exit(1);
}
if (JWT_SECRET.length < 32) {
  console.warn('⚠️ SECURITY WARNING: JWT_SECRET is shorter than 32 characters. Use a high-entropy secret (>=32 chars).');
}

const protect = async (req, res, next) => {
  let token;
  if (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  } else if (req.cookies && typeof req.cookies.token === 'string') {
    token = req.cookies.token;
  }

  if (!token || token.length > 2048) {
    return res.status(401).json({ message: 'Not authorized' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (!decoded?.id || !mongoose.Types.ObjectId.isValid(decoded.id)) {
      return res.status(401).json({ message: 'Token invalid' });
    }
    req.user = await User.findById(decoded.id).select('-password');
    if (!req.user) return res.status(401).json({ message: 'User no longer exists' });
    next();
  } catch {
    res.status(401).json({ message: 'Token invalid' });
  }
};

const requireAdmin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403).json({ message: 'Not authorized as admin' });
  }
};

module.exports = { protect, requireAdmin, JWT_SECRET };
