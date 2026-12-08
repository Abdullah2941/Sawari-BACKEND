const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { upload, ah, auth } = require('../middleware');
const { audit, sendOtp } = require('../utils');

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });
const CNIC = /^\d{5}-\d{7}-\d$/;
const PHONE = /^(\+92|0)3\d{2}-?\d{7}$/;
const fail = (res, msg, code = 400) => res.status(code).json({ error: msg });

async function issueOtp(email, purpose = 'verify') {
  const code = String(crypto.randomInt(100000, 1000000));
  const hash = await bcrypt.hash(code, 8);
  await db.query(`UPDATE otp_codes SET used = true WHERE email=$1 AND purpose=$2 AND used=false`, [email, purpose]);
  await db.query(
    `INSERT INTO otp_codes(email, purpose, code_hash, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')`,
    [email, purpose, hash]);
  await sendOtp(email, code);
}

// Owner signup: full name, father name, CNIC, phone, address, email, password + CNIC and license pictures.
// Client signup: full name, phone, address, email, password (no CNIC).
router.post('/signup', limiter,
  upload.fields([{ name: 'cnic_image', maxCount: 1 }, { name: 'license_image', maxCount: 1 }]),
  ah(async (req, res) => {
    const b = req.body || {};
    const role = b.role;
    if (!['owner', 'client'].includes(role)) return fail(res, 'role must be owner or client');
    const need = role === 'owner'
      ? ['full_name', 'father_name', 'cnic', 'phone', 'address', 'email', 'password']
      : ['full_name', 'phone', 'address', 'email', 'password'];
    for (const k of need) if (!b[k] || !String(b[k]).trim()) return fail(res, `${k} is required`);
    if (String(b.password).length < 8) return fail(res, 'Password must be at least 8 characters');
    if (!PHONE.test(b.phone)) return fail(res, 'Enter a valid Pakistani mobile number, e.g. 0300-1234567');
    if (role === 'owner') {
      if (!CNIC.test(b.cnic)) return fail(res, 'CNIC must look like 42101-1234567-1');
      if (!req.files || !req.files.cnic_image || !req.files.license_image)
        return fail(res, 'CNIC picture and driving license picture are required');
    }
    const email = String(b.email).toLowerCase().trim();
    const hash = await bcrypt.hash(b.password, 10);
    const f = req.files || {};
    try {
      await db.query(
        `INSERT INTO users(role, full_name, father_name, cnic, phone, address, email, password_hash,
                           cnic_image, license_image, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [role, b.full_name.trim(), b.father_name || null, role === 'owner' ? b.cnic : null,
         b.phone, b.address, email, hash,
         f.cnic_image ? f.cnic_image[0].filename : null,
         f.license_image ? f.license_image[0].filename : null,
         role === 'owner' ? 'pending' : 'active']);   // owners wait for admin approval
    } catch (e) {
      if (e.code === '23505') return fail(res, 'This email is already registered', 409);
      throw e;
    }
    await issueOtp(email);
    await audit(req, null, 'signup', { email, role });
    res.status(201).json({ message: 'Account created. Enter the OTP sent to your email.' });
  }));

router.post('/resend-otp', limiter, ah(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const { rows } = await db.query('SELECT email_verified FROM users WHERE email=$1', [email]);
  if (rows[0] && !rows[0].email_verified) await issueOtp(email);
  res.json({ message: 'If this email needs verification, a new code was sent.' });
}));

router.post('/verify-otp', limiter, ah(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const code = String(req.body.code || '');
  const { rows } = await db.query(
    `SELECT * FROM otp_codes WHERE email=$1 AND purpose='verify' AND used=false AND expires_at > now()
     ORDER BY id DESC LIMIT 1`, [email]);
  const otp = rows[0];
  if (!otp || otp.attempts >= 5) return fail(res, 'Code expired. Request a new one.');
  if (!(await bcrypt.compare(code, otp.code_hash))) {
    await db.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1', [otp.id]);
    return fail(res, 'Wrong code');
  }
  await db.query('UPDATE otp_codes SET used=true WHERE id=$1', [otp.id]);
  const u = await db.query('UPDATE users SET email_verified=true WHERE email=$1 RETURNING id, role', [email]);
  await audit(req, u.rows[0], 'email_verified', { email });
  res.json({ message: 'Email verified. You can log in now.' });
}));

async function login(req, res, allowedRoles) {
  const email = String((req.body || {}).email || '').toLowerCase().trim();
  const password = String((req.body || {}).password || '');
  const { rows } = await db.query('SELECT * FROM users WHERE email=$1', [email]);
  const u = rows[0];
  const ok = u && allowedRoles.includes(u.role) && (await bcrypt.compare(password, u.password_hash));
  if (!ok) {
    await audit(req, null, 'login_failed', { email });
    return fail(res, 'Wrong email or password', 401);
  }
  if (u.status === 'blocked') return fail(res, 'This account is blocked. Contact support.', 403);
  if (!u.email_verified) return fail(res, 'Verify your email with the OTP first', 403);
  const token = jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '12h' });
  await db.query('UPDATE users SET last_login_at = now() WHERE id=$1', [u.id]);
  await audit(req, u, 'login');
  res.json({ token, user: { id: u.id, role: u.role, full_name: u.full_name, email: u.email, status: u.status } });
}
router.post('/login', limiter, ah((req, res) => login(req, res, ['owner', 'client'])));
router.post('/admin-login', limiter, ah((req, res) => login(req, res, ['admin'])));

// Forgot password: a 6-digit code goes to the email, then the code sets a new password.
router.post('/forgot-password', limiter, ah(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const { rows } = await db.query('SELECT id FROM users WHERE email=$1 AND email_verified=true', [email]);
  if (rows[0]) await issueOtp(email, 'reset');
  res.json({ message: 'If this email is registered, a reset code was sent.' });   // same answer either way
}));

router.post('/reset-password', limiter, ah(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const { code, new_password } = req.body || {};
  if (String(new_password || '').length < 8) return fail(res, 'Password must be at least 8 characters');
  const { rows } = await db.query(
    `SELECT * FROM otp_codes WHERE email=$1 AND purpose='reset' AND used=false AND expires_at > now()
     ORDER BY id DESC LIMIT 1`, [email]);
  const otp = rows[0];
  if (!otp || otp.attempts >= 5) return fail(res, 'Code expired. Request a new one.');
  if (!(await bcrypt.compare(String(code || ''), otp.code_hash))) {
    await db.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1', [otp.id]);
    return fail(res, 'Wrong code');
  }
  await db.query('UPDATE otp_codes SET used=true WHERE id=$1', [otp.id]);
  const u = await db.query('UPDATE users SET password_hash=$1 WHERE email=$2 RETURNING id, role',
    [await bcrypt.hash(new_password, 10), email]);
  await audit(req, u.rows[0], 'password_reset');
  res.json({ message: 'Password changed. You can log in now.' });
}));

router.post('/change-password', auth, ah(async (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (String(new_password || '').length < 8) return fail(res, 'Password must be at least 8 characters');
  const u = (await db.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id])).rows[0];
  if (!(await bcrypt.compare(String(old_password || ''), u.password_hash))) return fail(res, 'Old password is wrong', 403);
  await db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(new_password, 10), req.user.id]);
  await audit(req, req.user, 'password_changed');
  res.json({ message: 'Password changed' });
}));

router.get('/me', auth, ah(async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, role, full_name, email, phone, address, status, profile_pic, banner FROM users WHERE id=$1', [req.user.id]);
  res.json(rows[0]);
}));

// Profile picture and banner (clients and owners)
router.patch('/profile', auth,
  upload.fields([{ name: 'profile_pic', maxCount: 1 }, { name: 'banner', maxCount: 1 }]),
  ah(async (req, res) => {
    const f = req.files || {};
    await db.query(
      `UPDATE users SET profile_pic = COALESCE($1, profile_pic), banner = COALESCE($2, banner),
              language = COALESCE($3, language) WHERE id=$4`,
      [f.profile_pic ? f.profile_pic[0].filename : null, f.banner ? f.banner[0].filename : null,
       ['en', 'ur'].includes((req.body || {}).language) ? req.body.language : null, req.user.id]);
    res.json({ message: 'Profile updated' });
  }));

module.exports = router;
