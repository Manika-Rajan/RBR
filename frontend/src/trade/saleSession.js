import { API } from './saleConfig';

// Emergency website fallback. False routes fresh sign-ins through the original
// site endpoints. Pause new purchases on the server before using this.
const USE_SALES_LOGIN = true;
const KEY = 'rbr.india.sales.v2';
const RENEW_API = 'https://nhcy2p4yp9.execute-api.ap-south-1.amazonaws.com';
const DEVICE_DB = 'rbr.india.sales.device.v1';
const ACTIVE_MS = 5 * 60 * 1000;
const provisional = new WeakSet();
let activeUntil = 0;
let loginEpoch = 0;
let renewing = null;
let retry = null;
let blockedToken = '';
let websiteOnlyContext = null;
const CHANGED = 'rbr:sales-login-changed';
const OPEN = 'rbr:sales-open-login';
const validToken = token => typeof token === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(token);
const live = () => ['https://rajanbusinessreports.in', 'https://www.rajanbusinessreports.in'].includes(window.location.origin) &&
  /^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(API);
const signal = () => window.dispatchEvent(new Event(CHANGED));
const configured = () => USE_SALES_LOGIN && live() &&
  API === 'https://q6637d5lf8.execute-api.ap-south-1.amazonaws.com' &&
  /^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(RENEW_API) && RENEW_API !== API;
const enrolled = rec => validToken(rec?.grant) && validToken(rec?.keyId);
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// The device key never goes in localStorage, a request body or a log. Wait
// for commit and read it back before attempting the single OTP verification.
function keyStore(operation, id, key) {
  return new Promise((resolve, reject) => {
    const open = window.indexedDB.open(DEVICE_DB, 1);
    let done = false;
    let transaction;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) reject(new Error('Device key storage unavailable.'));
      else resolve(result);
    };
    const timer = setTimeout(() => {
      finish(true);
      try { transaction?.abort(); } catch { /* Already complete. */ }
    }, 4000);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = open.onblocked = () => finish(true);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (done) return;
        transaction = db.transaction('keys', operation === 'get' ? 'readonly' : 'readwrite');
        const store = transaction.objectStore('keys');
        const request = operation === 'put' ? store.put(key, id) : store[operation](id);
        transaction.oncomplete = () => finish(false, request.result);
        transaction.onabort = transaction.onerror = () => finish(true);
      } catch { finish(true); } finally { db.close(); }
    };
  });
}

function forgetKey(id) {
  if (validToken(id)) keyStore('delete', id).catch(() => {});
}

function supportsRenewal() {
  try {
    return Boolean(configured() && window.crypto?.subtle && window.indexedDB &&
      typeof window.navigator?.locks?.request === 'function');
  } catch { return false; }
}

async function makeDevice() {
  if (!supportsRenewal()) return null;
  let keyId;
  try {
    const { subtle } = window.crypto;
    const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const { kty, crv, x, y } = await subtle.exportKey('jwk', pair.publicKey);
    if (pair.privateKey.extractable || !validToken(x) || !validToken(y)) return null;
    keyId = encode(window.crypto.getRandomValues(new Uint8Array(32)));
    await keyStore('put', keyId, pair.privateKey);
    const check = await keyStore('get', keyId);
    if (check?.type !== 'private' || check.extractable !== false) throw new Error();
    return { keyId, publicKey: { kty, crv, x, y } };
  } catch {
    forgetKey(keyId);
    return null;
  }
}

async function prepareLogin() {
  if (!supportsRenewal()) return null;
  // This probe contains no customer data or OTP. A paused pilot, rollback
  // or unreachable service keeps the original one-hour checkout sign-in.
  const [device, ready] = await Promise.all([
    makeDevice(),
    auth('ready', {}, null, true).then(data => data.ready === true, () => false),
  ]);
  if (ready) return device;
  forgetKey(device?.keyId);
  return null;
}

// These fields align the visible profile with the verified account, and
// never provide server access. Only a fresh server credential can do that.
function readRecord() {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw || raw.length > 512) return null;
    const stored = JSON.parse(raw);
    if (!validToken(stored?.token) || stored.token === blockedToken || !validToken(stored?.binding) ||
        !Number.isSafeInteger(stored?.expiresAt) || !/^\+91[6-9]\d{9}$/.test(stored.customerId)) return null;
    return stored;
  } catch { return null; }
}

function matchingAccount(rec) {
  if (!live() || !rec) return null;
  try {
    const storage = window.localStorage;
    const siteToken = storage.getItem('authToken') || '';
    if (storage.getItem('isLogin') !== 'true' || storage.getItem('userId') !== rec.customerId ||
        storage.getItem('userPhone') !== rec.customerId || siteToken.split('.')[2] !== rec.binding) return null;
    return siteToken;
  } catch { return null; }
}

export function currentSession() {
  const rec = readRecord();
  const siteToken = matchingAccount(rec);
  if (!siteToken || rec.expiresAt <= Date.now()) return null;
  return { token: rec.token, expiresAt: rec.expiresAt, customerId: rec.customerId, siteToken };
}

async function auth(path, body, token, device = false) {
  if (!(device ? configured() : live())) throw new Error('Sign-in service is not configured.');
  const base = device ? RENEW_API + '/session/' : API + '/login/';
  const controller = new AbortController();
  const wait = path === 'ready' ? 3000 : device && path !== 'verify' ? 12000 : 27000;
  const timeout = setTimeout(() => controller.abort(), wait);
  try {
    const res = await fetch(base + path, {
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

// Keep only opaque revocation references if the connection drops on logout.
// The server will never issue access on the strength of a reference alone.
const REVOKE = DEVICE_DB + '.logout';
const retiring = new Set();

function outstanding() {
  try {
    const raw = window.localStorage.getItem(REVOKE);
    const list = raw && raw.length < 1200 ? JSON.parse(raw) : null;
    return Array.isArray(list) ? list.filter(validToken).slice(-16) : [];
  } catch { return []; }
}

function storeOutstanding(ids) {
  try {
    if (ids.length) window.localStorage.setItem(REVOKE, JSON.stringify(ids.slice(-16)));
    else window.localStorage.removeItem(REVOKE);
  } catch { /* Always attempt the network request. */ }
}

function revoke(grant) {
  if (!configured() || retiring.has(grant)) return;
  const pending = outstanding();
  if (!pending.includes(grant)) storeOutstanding([...pending, grant]);
  retiring.add(grant);
  auth('logout', { grant }, null, true).then(result => {
    if (result.ok === true) storeOutstanding(outstanding().filter(value => value !== grant));
  }).catch(() => {}).finally(() => retiring.delete(grant));
}

function retryLogout() {
  if (configured()) outstanding().forEach(revoke);
}

function endAccess(record) {
  if (!record) return;
  if (enrolled(record)) {
    forgetKey(record.keyId);
    revoke(record.grant);
  }
  if (validToken(record.token)) auth('logout', {}, record.token).catch(() => {});
}

export function clearSession() {
  loginEpoch += 1;
  retry = null;
  forgetDisplay();
  const old = readRecord();
  // If storage became read-only, a watcher must still stop immediately.
  try { window.localStorage.removeItem(KEY); } catch {
    if (old) blockedToken = old.token;
  }
  signal();
  endAccess(old);
}

// A saved profile, a cached amount, and even a previous access token are
// insufficient for renewal. Only this origin's private key can sign a nonce.
function due() {
  const rec = readRecord();
  return enrolled(rec) && rec.expiresAt <= Date.now() && matchingAccount(rec) && configured() ? rec : null;
}

function sameLogin(rec, viewer, epoch) {
  const actual = readRecord();
  return loginEpoch === epoch && actual?.grant === rec.grant && actual.keyId === rec.keyId &&
    actual.token === rec.token && actual.customerId === rec.customerId && matchingAccount(actual) === viewer;
}

export function renewalStatus() {
  const rec = due();
  if (!rec) return '';
  if (!active() && !renewing) return 'idle';
  return retry?.grant === rec.grant && retry.at > Date.now() ? 'retry' : 'checking';
}

const active = () => !document.hidden && Date.now() < activeUntil;

async function renew(rec, viewer, epoch) {
  const current = () => sameLogin(rec, viewer, epoch);
  if (!current() || !active()) return;
  const key = await keyStore('get', rec.keyId).catch(() => null);
  if (!current() || !active()) return;
  if (key?.type !== 'private' || key.extractable !== false || key.algorithm?.namedCurve !== 'P-256') {
    clearSession();
    return;
  }
  const grant = rec.grant;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!current() || !active()) return;
    try {
      const { nonce } = await auth('challenge', { grant }, null, true);
      if (!current() || !active()) return;
      if (!validToken(nonce)) throw new Error('Invalid challenge.');
      const message = ['RBR-RENEW-1', window.location.origin, grant, nonce].join('\n');
      const signature = encode(await window.crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(message)));
      if (!current() || !active()) return;
      const result = await auth('renew', { grant, nonce, signature }, null, true);
      const next = result.tradeSession;
      if (!current()) {
        // Sign-out or an account switch won the race. A result that arrived
        // later must never replace the new account's session.
        if (readRecord()?.grant !== grant) endAccess({ ...rec, token: next?.token });
        return;
      }
      if (result.user?.userId !== rec.customerId || next?.grant !== grant ||
          !validToken(next.token) || next.token === rec.token || !Number.isSafeInteger(next.expiresAt) ||
          next.expiresAt <= Date.now() || next.expiresAt > Date.now() + 3660000) {
        clearSession();
        return;
      }
      window.localStorage.setItem(KEY, JSON.stringify({ ...rec, token: next.token, expiresAt: next.expiresAt }));
      retry = null;
      return;
    } catch (error) {
      if (attempt === 0 && error.status === 409) continue;
      throw error;
    }
  }
}

function startRenewal() {
  const rec = due();
  if (!rec || renewing || !active() || renewalStatus() === 'retry') return;
  if (!supportsRenewal()) { clearSession(); return; }
  const epoch = loginEpoch;
  const viewer = matchingAccount(rec);
  if (!viewer) return;
  // Serialize across all tabs. Re-read the account inside the lock so a
  // second tab uses the access token already renewed by the first.
  renewing = Promise.resolve().then(() => window.navigator.locks.request(DEVICE_DB,
    () => renew(rec, viewer, epoch))).catch(error => {
    if (!sameLogin(rec, viewer, epoch)) return;
    if (error.status === 401 || error.status === 403) { clearSession(); return; }
    const delay = retry?.grant === rec.grant ? Math.min(retry.delay * 2, 300000) : 15000;
    retry = { grant: rec.grant, at: Date.now() + delay, delay };
  }).finally(() => {
    renewing = null;
    signal();
  });
}

export function retryRenewal() {
  retry = null;
  activeUntil = Date.now() + ACTIVE_MS;
  startRenewal();
  signal();
}

export function watchSession(callback) {
  let last;
  const check = () => {
    startRenewal();
    const value = currentSession();
    const next = value?.token || renewalStatus();
    if (last !== next) { last = next; callback(value); }
    const old = readRecord();
    if (old && !enrolled(old) && old.expiresAt <= Date.now() && old.token === readRecord()?.token) {
      try { window.localStorage.removeItem(KEY); } catch { /* Expired entries are ignored. */ }
    }
  };
  const interact = () => {
    if (document.hidden) { activeUntil = 0; return; }
    activeUntil = Date.now() + ACTIVE_MS;
    check();
  };
  const movement = () => {
    if (activeUntil - Date.now() < ACTIVE_MS - 15000) interact();
  };
  const events = ['storage', CHANGED];
  const activity = ['pageshow', 'focus', 'pointerdown', 'keydown'];
  events.forEach(name => window.addEventListener(name, check));
  activity.forEach(name => window.addEventListener(name, interact));
  retryLogout();
  window.addEventListener('online', retryLogout);
  window.addEventListener('scroll', movement, { passive: true });
  window.addEventListener('pointermove', movement, { passive: true });
  document.addEventListener('visibilitychange', interact);
  const interval = window.setInterval(check, 1000);
  check();
  interact();
  return () => {
    window.clearInterval(interval);
    events.forEach(name => window.removeEventListener(name, check));
    activity.forEach(name => window.removeEventListener(name, interact));
    window.removeEventListener('online', retryLogout);
    window.removeEventListener('scroll', movement);
    window.removeEventListener('pointermove', movement);
    document.removeEventListener('visibilitychange', interact);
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
  const epoch = loginEpoch;
  const original = siteContext();
  const device = await prepareLogin();
  const body = { phone_number: phone, challenge, otp };
  if (device) body.publicKey = device.publicKey;
  let result;
  try {
    const unchanged = () => epoch === loginEpoch && original === siteContext();
    if (!unchanged()) throw new Error('Account changed.');
    // No fallback attempt once an OTP has been submitted.
    result = await auth('verify', body, null, Boolean(device));
    const sale = result.tradeSession;
    if (!unchanged() || result.user?.userId !== phone || !validToken(sale?.token) ||
        !validToken(result.token?.split('.')[2]) || !Number.isSafeInteger(sale?.expiresAt) ||
        sale.expiresAt <= Date.now()) throw new Error('Could not confirm this sign-in.');
    if (device && validToken(sale.grant)) {
      sale.keyId = device.keyId;
      provisional.add(sale);
      // The modal may have closed while the server was verifying the code.
      setTimeout(() => {
        if (provisional.delete(sale) && readRecord()?.grant !== sale.grant) endAccess(sale);
      }, 30000);
    } else forgetKey(device?.keyId);
    return result;
  } catch (error) {
    forgetKey(device?.keyId);
    if (device && result?.tradeSession) endAccess({ ...result.tradeSession, keyId: device.keyId });
    throw error;
  }
}

export function bindLogin(phone, siteToken, grant) {
  if (grant) provisional.delete(grant);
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
  loginEpoch += 1;
  retry = null;
  forgetDisplay();
  try {
    window.localStorage.setItem(KEY, JSON.stringify({
      token: grant.token, expiresAt: grant.expiresAt, customerId: phone, binding: siteToken.split('.')[2],
      ...(enrolled(grant) ? { grant: grant.grant, keyId: grant.keyId } : {}),
    }));
    if (currentSession()?.token !== grant.token) throw new Error();
  } catch {
    endAccess(grant);
    throw new Error('Enable website storage so your sign-in can be saved.');
  }
  if (old && old.token !== grant.token) endAccess(old);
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
