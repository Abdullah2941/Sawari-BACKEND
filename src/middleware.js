const jwt = require('jsonwebtoken');
const { User } = require('./models');

async function auth(req, res, next) {
  try {
    const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!t) return res.status(401).json({ error: 'Please log in' });
    const p = jwt.verify(t, process.env.JWT_SECRET);
    const u = await User.findById(p.id);
    // Treat both "blocked" (used by admin UI) and "suspended" as unavailable
    if (!u || u.status === 'suspended' || u.status === 'blocked') {
      return res.status(401).json({ error: 'Account unavailable' });
    }
    req.user = u;
    next();
  } catch (e) {
    res.status(401).json({ error: 'Invalid or expired session' });
  }
}

const roles = (...r) => (req, res, next) =>
  !req.user || !r.includes(req.user.role)
    ? res.status(403).json({ error: 'You do not have permission' })
    : next();

module.exports = { auth, roles };
