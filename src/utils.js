const nodemailer = require('nodemailer');
const db = require('./db');
const { normPlate, contactBlocked } = require('./text');
const rt = require('./realtime');

// Every important action is written to audit_logs with the time (admin sees all of it).
async function audit(req, user, action, details = {}) {
  try {
    await db.query(
      'INSERT INTO audit_logs(user_id, role, action, details, ip) VALUES ($1,$2,$3,$4,$5)',
      [user ? user.id : null, user ? user.role : null, action, details, req ? req.ip : null]
    );
  } catch (e) {
    console.error('audit failed:', e.message);
  }
}

let transport = null;
if (process.env.SMTP_HOST) {
  const port = Number(process.env.SMTP_PORT || 587);
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port, secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

async function sendOtp(email, code) {
  if (process.env.EMAILJS_SERVICE_ID) {
    const required = ['EMAILJS_TEMPLATE_ID', 'EMAILJS_PUBLIC_KEY'];
    const missing = required.filter(name => !process.env[name]);
    if (missing.length) {
      throw new Error(`EmailJS configuration is incomplete: ${missing.join(', ')}`);
    }

    const response = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        service_id: process.env.EMAILJS_SERVICE_ID,
        template_id: process.env.EMAILJS_TEMPLATE_ID,
        user_id: process.env.EMAILJS_PUBLIC_KEY,
        template_params: {
          [process.env.EMAILJS_EMAIL_PARAM || 'to_email']: email,
          [process.env.EMAILJS_OTP_PARAM || 'otp_code']: code
        }
      })
    });
    if (!response.ok) throw new Error(`EmailJS send failed (HTTP ${response.status})`);
    return;
  }

  if (!transport) { console.log(`[DEV] OTP for ${email}: ${code}`); return; }
  await transport.sendMail({
    from: process.env.MAIL_FROM, to: email,
    subject: 'Your Sawari verification code',
    text: `Your Sawari code is ${code}. It expires in 5 minutes.`
  });
}

const money = n => Math.round(Number(n) * 100) / 100;
const commissionFor = amount => money(amount * Number(process.env.COMMISSION_PERCENT || 10) / 100);

// Saves an in-app notification and pushes it live to the user if they are online.
async function notify(userId, { type, title, body = '', link = null }) {
  try {
    const { rows } = await db.query(
      'INSERT INTO notifications(user_id, type, title, body, link) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [userId, type, title, body, link]);
    rt.toUser(userId, 'notification', rows[0]);
    return rows[0];
  } catch (e) { console.error('notify failed:', e.message); }
}

module.exports = { audit, sendOtp, normPlate, contactBlocked, money, commissionFor, notify };
