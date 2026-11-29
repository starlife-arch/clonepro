import { getDb } from './_lib/firebase.js';
import { runNetlifyHandler } from './_lib/vercel-adapter.js';

async function netlifyHandler(req) {
  try {
    if (req.method !== 'POST') throw new Error('Method not allowed');
    const { checkoutId } = await req.json();
    if (!checkoutId) throw new Error('checkoutId is required');

    const db = getDb();
    const [deposits, fees] = await Promise.all([
      db.collection('deposits').where('checkoutId', '==', String(checkoutId)).limit(1).get(),
      db.collection('withdrawalFeePayments').where('checkoutId', '==', String(checkoutId)).limit(1).get()
    ]);
    if (deposits.empty && fees.empty) {
      return new Response(JSON.stringify({ success: false, error: 'Payment reference not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    const response = await fetch(`https://www.avenpay.co.ke/api/stk_push?check_status=${encodeURIComponent(checkoutId)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || data.message || 'AvenPay status check failed');

    return new Response(JSON.stringify({
      success: true,
      status: data.status || 'PENDING',
      mpesa_receipt_number: data.mpesa_receipt || data.mpesa_receipt_number || data.receipt || null,
      amount: data.amount,
      phone_number: data.phone_number || data.phone || null,
      result_code: data.result_code
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    return new Response(JSON.stringify({ success: false, error: error.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

export default async function handler(req, res) { return runNetlifyHandler(req, res, netlifyHandler); }
