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
  let paymentRef = null;
  try {
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    if (!match) return res.status(401).json({ success: false, error: 'Sign in is required' });
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const uid = decoded.uid;
    const { phone_number, withdrawalAmountUSD, method } = req.body || {};
    const withdrawalAmount = Number(withdrawalAmountUSD);
    if (!Number.isFinite(withdrawalAmount) || withdrawalAmount <= 0) return res.status(400).json({ success: false, error: 'Invalid withdrawal amount' });

    const db = getDb();
    const [userSnap, settingsSnap] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('platformSettings').doc('financial').get()
    ]);
    if (!userSnap.exists) return res.status(404).json({ success: false, error: 'User account not found' });
    const user = userSnap.data() || {};
    const settings = settingsSnap.exists ? settingsSnap.data() : {};
    const privileges = user.privileges || {};
    let rate = Number(settings.withdrawFeeRate ?? 0.0549);
    if (privileges.freeWithdrawFees === true) rate = 0;
    else if (privileges.promoAccessEnabled === true && Number.isFinite(Number(privileges.customWithdrawFeeRate))) rate = Number(privileges.customWithdrawFeeRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) return res.status(500).json({ success: false, error: 'Withdrawal fee setting is invalid' });
    const feeUSD = Number((withdrawalAmount * rate).toFixed(2));
    if (feeUSD <= 0) return res.status(400).json({ success: false, error: 'No withdrawal fee is due for this account' });

    const fx = Number(process.env.USD_TO_KES_RATE || 130);
    if (!Number.isFinite(fx) || fx <= 0) return res.status(500).json({ success: false, error: 'USD_TO_KES_RATE is invalid' });
    if (String(method || '').toLowerCase().includes('m-pesa') && withdrawalAmount > Math.min(3850, Math.floor((500000 / fx) * 100) / 100)) {
      return res.status(400).json({ success: false, error: 'M-Pesa withdrawals cannot exceed $3,850 or KES 500,000, whichever is lower' });
    }

    const phone = normalizePhone(phone_number);
    const apiKey = process.env.AVENPAY_API_KEY;
    if (!apiKey) return res.status(500).json({ success: false, error: 'AVENPAY_API_KEY is not configured' });
    const paymentId = 'withdrawal_fee_' + Date.now() + '_' + uid.slice(0, 6);
    paymentRef = db.collection('withdrawalFeePayments').doc(paymentId);
    const amountKES = Math.round(feeUSD * fx);
    await paymentRef.set({
      uid, withdrawalAmountUSD: withdrawalAmount, feeUSD, feeRate: rate,
      amountKES, phone, method: method || '', gateway: 'avenpay', status: 'initiating',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    const form = new URLSearchParams({ x_api_key: apiKey, phone_number: phone, amount: String(amountKES) });
    const response = await fetch('https://www.avenpay.co.ke/api/stk_push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || String(data.status || '').toLowerCase() !== 'success' || !data.checkout_id) {
      throw new Error(data.error || data.message || 'AvenPay did not return a checkout ID');
    }
    await paymentRef.update({
      checkoutId: data.checkout_id, status: 'pending',
      stkStartedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.json({ success: true, paymentId, checkoutId: data.checkout_id, feeUSD, amountKES });
  } catch (error) {
    if (paymentRef) await paymentRef.set({
      status: 'failed', failureReason: String(error.message || error),
      failedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true }).catch(() => {});
    console.error('[avenpay-withdrawal-fee-stk]', error);
    return res.status(500).json({ success: false, error: error.message || 'Could not initiate withdrawal fee payment' });
  }
}
