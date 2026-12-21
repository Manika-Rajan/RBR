import { API } from './saleConfig';

const ROUTES = new Set(['/wallet/balance', '/trade/order', '/trade/confirm', '/trade/recover', '/trade/file', '/trade/history']);
const FILE_HOST = 'rbr-in-sales-922250156832-v2.s3.ap-south-1.amazonaws.com';
const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';
const filters = ['phoneAvailable', 'emailAvailable', 'websiteAvailable', 'addressAvailable'];
let scriptReady;

// A whole credit is ten wallet units. Its price can be less than ₹10.
// Keep the *undiscounted* total within the exact integer range as well.
export function creditQuote(credits) {
  if (!Number.isSafeInteger(credits) || credits < 1 ||
      credits > Math.floor(Number.MAX_SAFE_INTEGER / 1000)) return null;
  const discount = credits > 50000 ? 25 : credits > 10000 ? 15 : credits > 5000 ? 10 : 0;
  const listPaise = credits * 1000;
  const savingsPaise = credits * (discount * 10);
  return { credits, units: credits * 10, discount, amountPaise: listPaise - savingsPaise, savingsPaise, listPaise };
}

// New top-ups carry paise directly. Existing orders and data files use rupees.
export function orderPaise(item) {
  return item.kind === 'topup' && item.amountPaise !== undefined ? item.amountPaise : item.rupees * 100;
}

export function newRequestId() {
  return Array.from(window.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export function fail(message, status = 0) {
  return Object.assign(new Error(message), { publicMessage: message, status });
}

export async function request(path, body, token, signal) {
  if (!/^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(API) ||
      !ROUTES.has(path) || (path === '/wallet/balance') !== (body === undefined) ||
      typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token) || signal.aborted) {
    throw fail('The secure connection is unavailable.');
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, 29000);
  try {
    const response = await fetch(API + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        Authorization: 'Bearer ' + token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data) || data.ok === false) {
      let message = 'The service could not complete your request. Check recent orders before paying again.';
      if (response.status === 401) message = 'Please sign in to check your account.';
      else if (response.status === 429) message = 'Request limit reached. Please try again later.';
      else if (response.status < 500 && typeof data?.error === 'string' && data.error.length <= 190) message = data.error;
      throw fail(message, response.status);
    }
    return data;
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
  }
}

export function loadCheckout() {
  if (typeof window.Razorpay === 'function') return Promise.resolve();
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT;
      script.async = true;
      const timer = setTimeout(() => finish(false), 15000);
      function finish(loaded) {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        if (loaded && typeof window.Razorpay === 'function') {
          resolve();
        } else {
          script.remove();
          scriptReady = null;
          reject(fail('Unable to open Razorpay. You can retry the same order in Recent orders.'));
        }
      }
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      document.head.appendChild(script);
    });
  }
  return scriptReady;
}

function paymentOrder(order) {
  return /^rzp_live_[a-zA-Z0-9]+$/.test(order.keyId || '') && /^order_[a-zA-Z0-9]+$/.test(order.orderId || '');
}

// A successful callback is only a request for server verification.
export function openCheckout(order, signal) {
  checkOrder(order);
  if (!paymentOrder(order) || order.status !== 'ready' || !['topup', 'direct'].includes(order.kind) || signal.aborted) {
    throw fail('The payment order is incomplete. Check recent orders.');
  }
  return new Promise((resolve, reject) => {
    let instance, done = false, failed = false;
    function finish(value, error) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve(value);
    }
    function cancel() {
      finish(null, fail('Checkout cancelled.'));
      try { instance.close(); } catch { /* No active modal. */ }
    }
    try {
      instance = new window.Razorpay({
        key: order.keyId, order_id: order.orderId, amount: orderPaise(order), currency: 'INR',
        name: 'Rajan Business Reports', theme: { color: '#205ed6' }, retry: { enabled: false },
        description: order.kind === 'topup' ? order.units / 10 + ' wallet credits' :
          'India trade data · ' + order.count + (order.count === 1 ? ' record' : ' records'),
        handler: data => {
          if (data?.razorpay_order_id !== order.orderId || !/^pay_[a-zA-Z0-9]+$/.test(data?.razorpay_payment_id || '') ||
              !/^[a-fA-F0-9]{64}$/.test(data?.razorpay_signature || '')) {
            finish(null, fail('Payment details did not match. Check this order before trying again.'));
            return;
          }
          finish({ id: order.id, razorpay_order_id: order.orderId,
            razorpay_payment_id: data.razorpay_payment_id, razorpay_signature: data.razorpay_signature });
        },
        modal: { confirm_close: true, ondismiss: () => finish(null, fail(failed
          ? 'Payment failed. Check this order before trying again.'
          : 'Checkout closed. Check the payment status before trying again.')) },
      });
      signal.addEventListener('abort', cancel);
      instance.on('payment.failed', () => { failed = true; });
      instance.open();
    } catch {
      finish(null, fail('Unable to start checkout. Check recent orders.'));
    }
  });
}

export function beginDownload(url, format) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.hostname !== FILE_HOST || target.username || target.password ||
      target.port || target.hash || !/^\/trade\/[0-9a-f]{32}\.(xlsx|csv)$/.test(target.pathname) ||
      !target.pathname.endsWith('.' + format) || !target.searchParams.get('versionId') ||
      !target.searchParams.get('X-Amz-Signature')) {
    throw fail('Unable to verify the download location. Use Recent orders to try again.');
  }
  const anchor = document.createElement('a');
  anchor.href = target.href;
  anchor.rel = 'noreferrer noopener';
  anchor.referrerPolicy = 'no-referrer';
  anchor.download = '';
  document.body.appendChild(anchor);
  try { anchor.click(); } finally { anchor.remove(); }
}

function validSelection(selection) {
  const f = selection?.filters;
  return selection?.tradeType === 'EXPORTS' && f && typeof f === 'object' && !Array.isArray(f) &&
    Object.keys(f).every(k => ['country', 'product'].includes(k)
      ? typeof f[k] === 'string' && f[k].length > 0 && f[k].length <= 100
      : filters.includes(k) && f[k] === true);
}

export function sameFile(a, b) {
  if (!validSelection(a?.selection) || !validSelection(b?.selection)) return false;
  const left = a.selection.filters, right = b.selection.filters;
  return a.scope === b.scope && a.quoteId === b.quoteId && a.count === b.count && a.format === b.format && Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(k => right[k] === left[k]);
}

function validTopup(item) {
  if (!Number.isSafeInteger(item.units) || item.units % 10 !== 0) return false;
  const quote = creditQuote(item.units / 10);
  if (!quote || (item.credits !== undefined && item.credits !== quote.credits)) return false;
  if (quote.credits <= 1000) {
    return item.amountPaise === undefined && item.rupees === item.units;
  }
  return item.rupees === undefined && item.currency === 'INR' && item.amountPaise === quote.amountPaise;
}

function matchesTopup(item, expected) {
  // Different quantities may cost exactly the same across a discount boundary.
  return expected.units === item.units && orderPaise(expected) === orderPaise(item) &&
    (expected.credits === undefined || expected.credits === item.units / 10) &&
    (expected.rupees === undefined || expected.rupees === item.rupees) &&
    (expected.currency === undefined || expected.currency === 'INR');
}

// Never infer paid ownership from the browser's recent-orders list. The server
// checks paid history, including other file formats and overlapping selections.
export function checkCoverage(data, count) {
  const c = data?.coverage;
  if (!c || ![c.matched, c.owned, c.changed, c.newCount].every(n =>
      Number.isSafeInteger(n) && n >= 0 && n <= 2000) || c.matched !== count ||
      c.owned + c.newCount !== count || c.changed > c.owned ||
      (c.addedDetails !== undefined && (!Number.isSafeInteger(c.addedDetails) ||
        c.addedDetails < 0 || c.addedDetails > c.changed)) ||
      typeof c.quoteId !== 'string' || !/^[a-f0-9]{64}$/.test(c.quoteId)) {
    throw fail('The selection has changed. Refresh the search to check your price again.');
  }
  return c;
}

export function checkOrder(item, expected) {
  const dataset = item?.kind !== 'topup';
  if (typeof item?.id !== 'string' || !/^[a-f0-9]{32}$/.test(item.id) ||
      !['wallet', 'direct', 'topup'].includes(item.kind) ||
      !['preparing', 'ready', 'posting', 'paid'].includes(item.status) ||
      !Number.isSafeInteger(item.createdAt) || item.createdAt <= 0 ||
      (item.currency !== undefined && item.currency !== 'INR') ||
      ((item.scope !== undefined || item.quoteId !== undefined) &&
        (!dataset || item.scope !== 'new' || typeof item.quoteId !== 'string' || !/^[a-f0-9]{64}$/.test(item.quoteId))) ||
      (dataset ? (item.amountPaise !== undefined || item.units !== item.rupees ||
        !Number.isSafeInteger(item.count) || item.count < 1 || item.count > 2000 ||
        item.rupees !== Math.ceil(item.count * 1723 / 100) || !['xlsx', 'csv'].includes(item.format) ||
        !validSelection(item.selection)) : !validTopup(item)) ||
      (item.status === 'ready' && item.kind !== 'wallet' && !paymentOrder(item))) {
    throw fail('Order details could not be verified. Please check Recent orders.');
  }
  if (expected && ((expected.id && expected.id !== item.id) ||
      (expected.orderId && item.orderId && expected.orderId !== item.orderId) ||
      expected.kind !== item.kind ||
      (dataset ? expected.rupees !== item.rupees || !sameFile(item, expected) : !matchesTopup(item, expected)))) {
    throw fail('The order has changed. Review your filters and price again.');
  }
  return item;
}
