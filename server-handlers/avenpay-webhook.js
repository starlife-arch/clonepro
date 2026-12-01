import nodemailer from 'nodemailer';
import { getDb, admin } from './_lib/firebase.js';
import { sendTelegramMessage } from './_lib/telegram.js';
import { runNetlifyHandler } from './_lib/vercel-adapter.js';

async function sendPaymentReceivedEmail(deposit) {
  if (!deposit.userEmail) return;
  const transporter = nodemailer.createTransport({ host: 'smtp-relay.brevo.com', port: Number(process.env.SMTP_PORT || 2525), secure: false, auth: { user: process.env.BREVO_SMTP_USER, pass: process.env.BREVO_SMTP_PASS } });
  await transporter.sendMail({
    from: 'deposits@starlifeadvert.com', to: deposit.userEmail, subject: 'M-Pesa Payment Received',
    text: `Hello ${deposit.userName || 'Member'}, we received your M-Pesa payment. It is awaiting admin confirmation and your funds will be credited once approved.`
  });
}

async function netlifyHandler(req) {
  if (req.method !== 'POST') return new Response(JSON.stringify({ received: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  try {
    const { checkout_id, status: callbackStatus } = await req.json();
    if (!checkout_id) return new Response(JSON.stringify({ received: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    // Never trust a browser/client supplied success state. Confirm the transaction directly with AvenPay.
    const verifiedResponse = await fetch(`https://www.avenpay.co.ke/api/stk_push?check_status=${encodeURIComponent(checkout_id)}`);
    const verified = await verifiedResponse.json().catch(() => ({}));
    if (!verifiedResponse.ok) throw new Error(verified.error || verified.message || 'AvenPay transaction verification failed');
    const status = String(verified.status || callbackStatus || '').toUpperCase();
    const successful = status === 'SUCCESS' && Number(verified.result_code) === 0;
    const failed = status === 'FAILED' || status === 'FAILURE';

    const db = getDb();
    const feePayments = await db.collection('withdrawalFeePayments').where('checkoutId', '==', checkout_id).limit(1).get();
    if (!feePayments.empty) {
      const feeDoc = feePayments.docs[0];
      const fee = feeDoc.data();
      if (successful && Number(verified.amount) === Number(fee.amountKES)) {
        await db.runTransaction(async tx => {
          const fresh = await tx.get(feeDoc.ref);
          if (fresh.exists && fresh.data().status !== 'paid') {
            tx.update(feeDoc.ref, { status: 'paid', mpesaReceipt: verified.mpesa_receipt || verified.mpesa_receipt_number || null, paidAt: admin.firestore.FieldValue.serverTimestamp() });
          }
        });
      } else if (failed && fee.status !== 'paid') {
        await feeDoc.ref.update({ status: 'failed', failedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
      return new Response(JSON.stringify({ received: true, type: 'withdrawal_fee' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    const deposits = await db.collection('deposits').where('checkoutId', '==', checkout_id).limit(1).get();
    if (deposits.empty) return new Response(JSON.stringify({ received: true, ignored: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const depositDoc = deposits.docs[0];
    const deposit = depositDoc.data();
    if (successful && Number(verified.amount) === Number(deposit.amountKES)) {
      let newlyPaid = false;
      await db.runTransaction(async tx => {
        const fresh = await tx.get(depositDoc.ref);
        if (fresh.exists && !['awaiting_approval', 'approved'].includes(fresh.data().status)) {
          tx.update(depositDoc.ref, { status: 'awaiting_approval', mpesaReceipt: verified.mpesa_receipt || verified.mpesa_receipt_number || null, paidAt: admin.firestore.FieldValue.serverTimestamp() });
          newlyPaid = true;
        }
      });
      if (newlyPaid) {
        await Promise.allSettled([
          sendTelegramMessage(`💚 New AvenPay M-Pesa deposit received!\\nUser: ${deposit.userName}\\nAmount: KES ${verified.amount} ($${deposit.amountUSD})\\nReceipt: ${verified.mpesa_receipt || verified.mpesa_receipt_number || 'N/A'}\\nAwaiting admin approval.`),
          sendPaymentReceivedEmail(deposit)
        ]);
      }
    } else if (failed && deposit.status !== 'awaiting_approval' && deposit.status !== 'approved') {
      await depositDoc.ref.update({ status: 'failed', failedAt: admin.firestore.FieldValue.serverTimestamp() });
    }
  } catch (error) {
    console.error('[avenpay-webhook] failed', error);
  }
  return new Response(JSON.stringify({ received: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

export default async function handler(req, res) { return runNetlifyHandler(req, res, netlifyHandler); }
