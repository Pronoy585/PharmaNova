const nodemailer = require('nodemailer');
const env = require('../config/env');

let transporter = null;
if (env.SMTP.host) {
  transporter = nodemailer.createTransport({
    host: env.SMTP.host,
    port: env.SMTP.port,
    secure: env.SMTP.port === 465,
    auth: env.SMTP.user ? { user: env.SMTP.user, pass: env.SMTP.pass } : undefined,
  });
}

/**
 * Sends an e-mail through SMTP when configured.
 * Returns true when actually sent, false when SMTP is not configured
 * (the caller/log makes that visible instead of silently pretending).
 */
async function sendMail({ to, subject, text, html }) {
  if (!transporter) {
    if (!env.isTest) console.log(`[mailer] SMTP not configured. Email to ${to}: ${subject}\n${text}`);
    return false;
  }
  await transporter.sendMail({ from: env.SMTP.from, to, subject, text, html });
  return true;
}

module.exports = { sendMail };
