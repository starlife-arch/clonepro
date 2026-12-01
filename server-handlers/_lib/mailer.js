// Shared email sender.
// Render's free plan blocks outbound SMTP (ports 25/465/587), which makes nodemailer time out.
// So when BREVO_API_KEY is set we send over HTTPS using Brevo's API (never blocked).
// Without it we fall back to Brevo SMTP on port 2525.
import nodemailer from 'nodemailer';

function parseAddress(value) {
  const s = String(value || '').trim();
  const m = s.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
  if (m) return { name: m[1].trim() || undefined, email: m[2].trim() };
  return { email: s };
}

function toList(to) {
  const arr = Array.isArray(to) ? to : String(to || '').split(',');
  return arr.map((x) => String(x).trim()).filter(Boolean).map(parseAddress);
}

let smtp = null;
function smtpTransport() {
  if (!smtp) {
    smtp = nodemailer.createTransport({
      host: 'smtp-relay.brevo.com',
      port: Number(process.env.SMTP_PORT || 2525),
      secure: false,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
      auth: { user: process.env.BREVO_SMTP_USER, pass: process.env.BREVO_SMTP_PASS },
    });
  }
  return smtp;
}

export async function sendMail({ from, to, subject, html, text, replyTo }) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    return smtpTransport().sendMail({ from, to, subject, html, text, replyTo });
  }

  const payload = { sender: parseAddress(from), to: toList(to), subject };
  if (html) payload.htmlContent = html;
  if (text) payload.textContent = text;
  if (!html && !text) payload.textContent = ' ';
  if (replyTo) payload.replyTo = parseAddress(replyTo);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Brevo API ${res.status}: ${data.message || data.code || 'send failed'}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}
