const nodemailer = require('nodemailer');

/**
 * Send a 6-digit OTP email.
 * In development (NODE_ENV !== 'production'), the OTP is ALWAYS printed
 * to the backend console so you can test without a working SMTP mailbox.
 * In production, a real SMTP configuration is required.
 */
async function sendCode(to, code, purpose = 'verification') {
  const isProd = process.env.NODE_ENV === 'production';
  const hasSmtp = !!(process.env.SMTP_USER && process.env.SMTP_PASS);

  // Always log clearly in non-production so developers can copy the OTP
  if (!isProd) {
    console.log('');
    console.log('================================================');
    console.log(`[DEV OTP] purpose=${purpose}`);
    console.log(`[DEV OTP] email  =${to}`);
    console.log(`[DEV OTP] code   =${code}`);
    console.log(`[DEV OTP] expires in 5 minutes`);
    console.log('================================================');
    console.log('');
  }

  if (!hasSmtp) {
    if (isProd) {
      throw new Error('Email service is not configured. Set SMTP_USER and SMTP_PASS in .env');
    }
    // Development without SMTP: OTP already printed above — succeed silently
    return { sent: false, reason: 'no_smtp_dev' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || 'false') === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: String(process.env.SMTP_PASS || '').replace(/\s/g, '')
      },
      // Helps with some Gmail / network environments
      tls: { rejectUnauthorized: false }
    });

    const subject =
      purpose === 'reset'
        ? 'Qafila password reset code'
        : 'Verify your Qafila email';

    await transporter.sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to,
      subject,
      text: `Your Qafila ${purpose} code is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px">
          <h2 style="color:#1a1a1a;margin:0 0 12px">Qafila</h2>
          <p style="color:#333;font-size:15px">Your ${purpose} code is:</p>
          <p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#0b5fff;margin:16px 0">${code}</p>
          <p style="color:#666;font-size:13px">This code expires in 5 minutes. If you did not request it, you can ignore this email.</p>
        </div>
      `
    });

    console.log(`[mail] OTP sent successfully to ${to}`);
    return { sent: true };
  } catch (err) {
    console.error('[mail] Failed to send OTP email:', err.message);

    // In development, never block signup/login just because SMTP is misconfigured
    if (!isProd) {
      console.warn('[mail] Continuing in development mode. Use the OTP printed above.');
      return { sent: false, reason: 'smtp_error_dev', error: err.message };
    }

    // Production: surface the error so the API returns a clear message
    throw new Error('Could not send verification email. Please try again later or contact support.');
  }
}

module.exports = { sendCode };
