import { getDb, admin } from './_lib/firebase.js';

function normalizePhone(value) {
  // Accept 0740276456, 740276456, 254740276456, +254740276456, "0740 276 456", "+254-740-276-456"
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  throw new Error('Enter a valid Kenyan M-Pesa phone number');
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const { phone_number, amountUSD, uid, userName, userEmail } = req.body || {};
    if (!phone_number || amountUSD === undefined || !uid || !userName || !userEmail) {
      return res.status(400).json({ success: false, error: 'phone_number, amountUSD, uid, userName and userEmail are required' });
    }
    const usd = Number(amountUSD);
    if (!Number.isFinite(usd) || usd <= 0) return res.status(400).json({ success: false, error: 'amountUSD must be a positive number' });

    const apiKey = process.env.AVENPAY_API_KEY;
    if (!apiKey) return res.status(500).json({ success: false, error: 'AVENPAY_API_KEY is not configured' });

    const phone = normalizePhone(phone_number);
    const fx = Number(process.env.USD_TO_KES_RATE || 130);
    if (!Number.isFinite(fx) || fx <= 0) return res.status(500).json({ success: false, error: 'USD_TO_KES_RATE is invalid' });
    const amountKES = Math.round(usd * fx);
    const formBody = new URLSearchParams({ x_api_key: apiKey, phone_number: phone, amount: String(amountKES) });
    const response = await fetch('https://www.avenpay.co.ke/api/stk_push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody.toString()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || String(data.status || '').toLowerCase() !== 'success' || !data.checkout_id) {
      throw new Error(data.error || data.message || 'AvenPay did not accept the STK Push request');
    }

    const checkoutId = String(data.checkout_id);
    const depositId = `avenpay_${Date.now()}_${String(uid).substring(0, 6)}`;
    const db = getDb();
    await db.collection('deposits').doc(depositId).set({
      uid, userName, userEmail, amountUSD: usd, amountKES, amount: usd,
      method: 'M-Pesa (AvenPay)', gateway: 'avenpay', status: 'pending',
      checkoutId, phone,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.json({ success: true, checkoutId });
  } catch (error) {
    console.error('[avenpay-stk-push] failed:', error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
}
