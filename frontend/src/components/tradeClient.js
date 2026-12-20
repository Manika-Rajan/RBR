const WALLET = 'https://s6d4uanuhg.execute-api.ap-south-1.amazonaws.com';
const TRADE = 'https://3mgsehfb84.execute-api.ap-south-1.amazonaws.com';
let lastRequest = 0;

export function fail(message, status = 0) {
  return Object.assign(new Error(message), { publicMessage: message, status });
}

export async function request(path, body, token) {
  const trade = ['/trade/history', '/trade/download', '/trade/file'].includes(path);
  if (!trade && !['/wallet/auth/send', '/wallet/auth/verify', '/wallet/balance', '/wallet/auth/logout'].includes(path)) {
    throw fail('Unknown wallet action.');
  }
  if (trade && (!/^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(TRADE) || !token)) {
    throw fail('Wallet downloads are unavailable.');
  }
  // Respect the existing pilot API throttle even during automatic refreshes.
  const delay = lastRequest + 560 - Date.now();
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  lastRequest = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch((trade ? TRADE : WALLET) + path, {
      method: path === '/wallet/balance' ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== 'object' || data.ok === false) {
      const messages = {
        401: token ? 'Verify your mobile number again and check your wallet.' : 'Invalid or expired code.',
        403: 'This wallet pilot is restricted to the approved mobile number.',
        409: 'The available data or wallet balance changed. Refresh your wallet and search again.',
        429: 'Please wait before trying again. Daily SMS limits also apply.',
      };
      throw fail(messages[response.status] || 'Request interrupted. Check your wallet before trying again.', response.status);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function canSaveFile() {
  return Boolean(window.crypto?.subtle && window.URL?.createObjectURL && window.atob);
}

export async function saveFile(data, signedIn) {
  if (!canSaveFile() || typeof data.fileBase64 !== 'string' || data.fileBase64.length > 600000 ||
      !/^[a-f0-9]{64}$/.test(data.sha256)) throw fail('Unable to verify your file. Use Download again.');
  const bytes = Uint8Array.from(window.atob(data.fileBase64), ch => ch.charCodeAt(0));
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (hash !== data.sha256 || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) {
    throw fail('File verification failed. Use Download again.');
  }
  if (!signedIn()) throw fail('Verify your mobile number again to access the saved file.');
  const url = window.URL.createObjectURL(new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const anchor = document.createElement('a');
  try {
    anchor.href = url;
    anchor.download = 'RBR-India-Thailand.xlsx';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => window.URL.revokeObjectURL(url), 60000);
  }
}
