// Shared AvenPay STK Push caller. Logs the REAL gateway response so failures are diagnosable.
export async function avenpayStkPush({ phone, amountKES, tag = 'avenpay' }) {
  const apiKey = process.env.AVENPAY_API_KEY;
  if (!apiKey) throw new Error('AVENPAY_API_KEY is not configured');

  const body = new URLSearchParams({
    x_api_key: apiKey.trim(),
    phone_number: phone,
    amount: String(Math.round(amountKES)),
  });

  let response;
  try {
    response = await fetch('https://www.avenpay.co.ke/api/stk_push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    console.error(`[${tag}] network error calling AvenPay:`, err.name, err.cause?.code || err.message);
    throw new Error('Could not reach AvenPay. Please try again.');
  }

  const raw = await response.text();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* not JSON (HTML challenge page, etc.) */ }

  // Safe diagnostics: never logs the API key.
  console.log(`[${tag}] AvenPay HTTP ${response.status} ${response.headers.get('content-type') || ''} ` +
    `(final url: ${response.url}) body: ${raw.slice(0, 600)}`);

  const checkoutId = data.checkout_id || data.checkoutId || data.CheckoutRequestID ||
    data.data?.checkout_id || data.data?.CheckoutRequestID;
  const status = String(data.status || '').toLowerCase();
  const looksFailed = ['error', 'failed', 'fail'].includes(status);

  if (!response.ok || looksFailed || !checkoutId) {
    const gatewayMsg = data.error || data.message || data.errorMessage || data.data?.message;
    throw new Error(gatewayMsg ||
      (Object.keys(data).length ? `AvenPay rejected the request (HTTP ${response.status})`
                                : `AvenPay returned a non-JSON response (HTTP ${response.status})`));
  }
  return { checkoutId: String(checkoutId), raw: data };
}
