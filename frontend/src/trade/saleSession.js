import { API } from './saleConfig';

// Emergency website fallback. False routes fresh sign-ins through the original
// site endpoints. Pause new purchases on the server before using this.
const USE_SALES_LOGIN = true;
const KEY = 'rbr.india.sales.v2';
let websiteOnlyContext = null;
const CHANGED = 'rbr:sales-login-changed';
const OPEN = 'rbr:sales-open-login';
const validToken = token => typeof token === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(token);
const live = () => ['https://rajanbusinessreports.in', 'https://www.rajanbusinessreports.in'].includes(window.location.origin) &&
  /^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(API);
const signal = () => window.dispatchEvent(new Event(CHANGED));

// These fields align the visible profile with the verified account, and
// never provide server access. Only a fresh server credential can do that.
function readRecord() {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw || raw.length > 512) return null;
    const stored = JSON.parse(raw);
    if (!validToken(stored?.token) || !validToken(stored?.binding) ||
        !Number.isSafeInteger(stored?.expiresAt) || !/^\+91[6-9]\d{9}$/.test(stored.customerId)) return null;
    return stored;
  } catch { return null; }
}

export function currentSession() {
  const rec = readRecord();
  if (!live() || !rec || rec.expiresAt <= Date.now()) return null;
  try {
    const storage = window.localStorage;
    const siteToken = storage.getItem('authToken') || '';
    if (storage.getItem('isLogin') !== 'true' || storage.getItem('userId') !== rec.customerId ||
        storage.getItem('userPhone') !== rec.customerId || siteToken.split('.')[2] !== rec.binding) return null;
    return { token: rec.token, expiresAt: rec.expiresAt, customerId: rec.customerId, siteToken };
  } catch { return null; }
}

async function auth(path, body, token) {
  if (!live()) throw new Error('Sign-in service is not configured.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 27000);
  try {
    const res = await fetch(API + '/login/' + path, {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', keepalive: path === 'logout', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      const error = new Error(res.status === 401 ? 'Invalid or expired code. Please check the code.' :
        res.status === 429 ? 'Please wait before requesting another code.' :
          'Sign-in could not be confirmed. Please try again shortly.');
      error.status = res.status;
      throw error;
    }
    return data;
  } finally { clearTimeout(timeout); }
}

export function clearSession() {
  forgetDisplay();
  const old = readRecord();
  try { window.localStorage.removeItem(KEY); } catch { /* Storage is blocked. */ }
  signal();
  if (old) auth('logout', {}, old.token).catch(() => {});
}

export function watchSession(callback) {
  let last;
  const check = () => {
    const value = currentSession();
    const next = value?.token || '';
    if (last !== next) { last = next; callback(value); }
    const old = readRecord();
    if (old && old.expiresAt <= Date.now() && old.token === readRecord()?.token) {
      try { window.localStorage.removeItem(KEY); } catch { /* Expired entries are ignored. */ }
    }
  };
  const events = ['storage', 'pageshow', 'focus', CHANGED];
  events.forEach(name => window.addEventListener(name, check));
  const interval = window.setInterval(check, 1000);
  check();
  return () => {
    window.clearInterval(interval);
    events.forEach(name => window.removeEventListener(name, check));
  };
}

export function requestLogin() { window.dispatchEvent(new Event(OPEN)); }
export function onLoginRequest(listener) {
  window.addEventListener(OPEN, listener);
  return () => window.removeEventListener(OPEN, listener);
}

// A legacy-only response is explicit and occurs before any SMS. A timeout
// must never silently resend through the old endpoint.
export async function startLogin(phone) {
  if (!USE_SALES_LOGIN || !live()) return null;
  if (!/^\+91[6-9][0-9]{9}$/.test(phone)) return null;
  const result = await auth('send', { phone_number: phone });
  if (result.legacy === true && !result.challenge) return null;
  if (!validToken(result.challenge)) throw new Error('Please request a fresh code.');
  return result.challenge;
}

export async function confirmLogin(phone, challenge, otp) {
  const result = await auth('verify', { phone_number: phone, challenge, otp });
  if (result.user?.userId !== phone || !validToken(result.tradeSession?.token) ||
      !validToken(result.token?.split('.')[2]) || !Number.isSafeInteger(result.tradeSession?.expiresAt) ||
      result.tradeSession.expiresAt <= Date.now()) throw new Error('Could not confirm this sign-in.');
  return result;
}

export function bindLogin(phone, siteToken, grant) {
  const old = readRecord();
  if (!grant) {
    clearSession();
    // One encrypted display-only flag for this website login. It cannot grant
    // wallet access. A new login or logout invalidates it just like a balance.
    const context = siteContext();
    websiteOnlyContext = context;
    signal();
    const mine = generation;
    if (context) remember({ context }, null, () => generation === mine &&
      siteContext() === context, null);
    return;
  }
  forgetDisplay();
  try {
    window.localStorage.setItem(KEY, JSON.stringify({
      token: grant.token, expiresAt: grant.expiresAt, customerId: phone, binding: siteToken.split('.')[2],
    }));
    if (currentSession()?.token !== grant.token) throw new Error();
  } catch {
    auth('logout', {}, grant.token).catch(() => {});
    throw new Error('Enable website storage so your sign-in can be saved.');
  }
  if (old && old.token !== grant.token) auth('logout', {}, old.token).catch(() => {});
  signal();
}

// Encrypted display only. This can never enable a purchase or a download.
const savedKey = 'rbr.india.sales.display.v2';

function stored() {
  try { return window.localStorage.getItem(savedKey); }
  catch { return null; }
}

function clearStored(expected) {
  try {
    if (expected && stored() === expected) window.localStorage.removeItem(savedKey);
  } catch { /* A storage error must never affect the actual wallet. */ }
}

async function displayKey(context, salt) {
  const utf8 = new TextEncoder();
  const subtle = window.crypto.subtle;
  const base = await subtle.importKey('raw', utf8.encode(context), 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(savedKey) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function remember(site, units, current, previous) {
  // Called exclusively after the credits API passed both ownership and
  // integer checks. Never store an amount from a price, button or event.
  try {
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const key = await displayKey(site.context, salt);
    const data = new TextEncoder().encode(JSON.stringify({ units, checkedAt: Date.now() }));
    const bytes = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    const raw = btoa(String.fromCharCode(...salt, ...iv, ...new Uint8Array(bytes)));
    if (!current() || stored() !== previous) return previous;
    window.localStorage.setItem(savedKey, raw);
    return raw;
  } catch {
    // If storage is full, don't leave an earlier balance as the latest one.
    if (current()) clearStored(previous);
    return null;
  }
}

async function recall(site, raw) {
  if (!raw || raw.length > 256) return null;
  try {
    const bytes = Uint8Array.from(window.atob(raw), c => c.charCodeAt(0));
    if (bytes.length < 45) return null;
    const key = await displayKey(site.context, bytes.slice(0, 16));
    const data = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(16, 28) }, key, bytes.slice(28)
    );
    const { units, checkedAt } = JSON.parse(new TextDecoder().decode(data));
    if (units === null) return { websiteOnly: true };
    if (Number.isSafeInteger(units) && units >= 0 && Number.isSafeInteger(checkedAt) &&
        checkedAt > 0 && checkedAt <= Date.now() + 60000) return { units, checkedAt };
  } catch { /* Different login, damaged record or local storage unavailable. */ }
  return null;
}


let generation = 0;
export function forgetDisplay() {
  websiteOnlyContext = null;
  generation += 1;
  clearStored(stored());
}

function siteContext() {
  try {
    const s = window.localStorage;
    const id = s.getItem('userId');
    const site = s.getItem('authToken');
    if (s.getItem('isLogin') !== 'true' || !site || !id || s.getItem('userPhone') !== id) return null;
    return JSON.stringify([id, site]);
  } catch { return null; }
}

export function rememberDisplay(token, units) {
  if (!Number.isSafeInteger(units) || units < 0 || currentSession()?.token !== token) return;
  const context = siteContext();
  const mine = ++generation;
  if (context) remember({ context }, units, () => generation === mine &&
    currentSession()?.token === token && siteContext() === context, stored());
}

export function watchDisplay(viewer, callback) {
  let active = true;
  let serial = 0;
  function check() {
    const request = ++serial;
    const context = siteContext();
    const raw = stored();
    if (!viewer?.isLogin || !viewer.token || viewer.userId !== viewer.phone ||
        context !== JSON.stringify([viewer.userId, viewer.token])) return callback(null);
    if (context === websiteOnlyContext) return callback({ websiteOnly: true, viewer });
    if (!raw) return callback(null);
    callback({ checking: true, viewer });
    recall({ context }, raw).then(value => {
      if (active && request === serial) {
        callback(value && siteContext() === context && raw === stored() ? { ...value, viewer } : null);
      }
    });
  }
  check();
  window.addEventListener('storage', check);
  window.addEventListener(CHANGED, check);
  return () => {
    active = false;
    window.removeEventListener('storage', check);
    window.removeEventListener(CHANGED, check);
  };
}
