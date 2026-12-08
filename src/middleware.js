const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const db = require('./db');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
// CNIC, license and plate images are private (admin only). Vehicle photos and profile pictures are public to logged-in users.
const PRIVATE_FIELDS = ['cnic_image', 'license_image', 'plate_image'];
['private', 'public'].forEach(k => fs.mkdirSync(path.join(UPLOAD_DIR, k), { recursive: true }));

const storage = multer.diskStorage({
  destination: (req, file, cb) =>
    cb(null, path.join(UPLOAD_DIR, PRIVATE_FIELDS.includes(file.fieldname) ? 'private' : 'public')),
  filename: (req, file, cb) =>
    cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, ''))
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 12 },
  fileFilter: (req, file, cb) =>
    /^image\/(jpeg|png|webp)$/.test(file.mimetype) ? cb(null, true) : cb(new Error('Only JPG, PNG or WEBP images are allowed'))
});

const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function auth(req, res, next) {
  try {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Login required' });
    const p = jwt.verify(token, process.env.JWT_SECRET);
    const { rows } = await db.query('SELECT id, role, full_name, email, status FROM users WHERE id=$1', [p.id]);
    const u = rows[0];
    if (!u || u.status === 'blocked') return res.status(403).json({ error: 'Account unavailable' });
    req.user = u;
    next();
  } catch (e) {
    res.status(401).json({ error: 'Invalid or expired session' });
  }
}

const role = (...allowed) => (req, res, next) =>
  allowed.includes(req.user.role) ? next() : res.status(403).json({ error: 'Not allowed for your role' });

module.exports = { upload, ah, auth, role, UPLOAD_DIR };
