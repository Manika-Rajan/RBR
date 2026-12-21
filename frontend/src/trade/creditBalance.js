// The installer substitutes one API ID. A missing or malformed ID fails closed.
const API = 'https://6jfnc2zr0i.execute-api.ap-south-1.amazonaws.com';
const configured = /^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(API);
const keys = { balance: 'rbr.trade.balance.v1', wallet: 'rbr.india.trade.pilot.session.v1' };
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

function decode(part) {
  return JSON.parse(window.atob(part.replace(/-/g, '+').replace(/_/g, '/')));
}

// These checks only control the display and detect a different login. A
// website JWT, profile, or phone cannot authorize any credits API request.
export function readSite() {
  let token, profile;
  try {
    const store = window.localStorage;
    token = store.getItem('authToken');
    if (!token || store.getItem('isLogin') === 'false') return { status: 'guest' };
    profile = JSON.parse(store.getItem('userInfo') || 'null');
  } catch { return { status: 'blocked' }; }
  if (profile?.isLogin !== true) return { status: 'guest' };
  const id = profile.userId || profile.phone;
  if (profile.token !== token || token.length > 8192 || typeof id !== 'string' ||
      !/^\+91[6-9][0-9]{9}$/.test(id) ||
      (profile.phone != null && profile.phone !== id) ||
      (profile.userId != null && profile.userId !== id)) return { status: 'unlinked' };
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !opaque(parts[2]) || decode(parts[0]).alg !== 'HS256') {
      return { status: 'unlinked' };
    }
    const claims = decode(parts[1]);
    if (claims.userId !== id || !Number.isSafeInteger(claims.exp) ||
        !Number.isSafeInteger(claims.exp * 1000)) return { status: 'unlinked' };
    const expiresAt = claims.exp * 1000;
    if (expiresAt <= Date.now()) return { status: 'expired' };
    return { status: 'signed-in', id, binding: parts[2], expiresAt,
      context: JSON.stringify([token, profile.token, id]) };
  } catch { return { status: 'unlinked' }; }
}

export async function fingerprint(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

function parseGrant(raw, mode, site) {
  if (!raw || raw.length > 2048 || site.status !== 'signed-in') return null;
  let record;
  try { record = JSON.parse(raw); } catch { return null; }
  if (!opaque(record?.token) || record.token === site.binding ||
      !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= Date.now()) return null;
  if (mode === 'balance') {
    if (record.status !== 'ready' || record.binding !== site.binding ||
        record.expiresAt > Math.min(site.expiresAt, Date.now() + 3600000)) return null;
  } else if (typeof record.binding !== 'string' || !/^[a-f0-9]{64}$/.test(record.binding) ||
      record.expiresAt > Date.now() + 900000) return null;
  return { mode, token: record.token, expiresAt: record.expiresAt, binding: record.binding };
}

function snapshot() {
  const site = readSite();
  if (site.status !== 'signed-in') return { site, key: site.status, grants: [] };
  try {
    // Prefer the least privileged credential. Never copy a credential between
    // session keys, change a binding, or extend an original expiry.
    const grants = ['balance', 'wallet'].map(mode =>
      parseGrant(window.sessionStorage.getItem(keys[mode]), mode, site)).filter(Boolean);
    return { site, grants, key: JSON.stringify([site.context, grants]) };
  } catch { return { site, grants: [], key: 'blocked', blocked: true }; }
}

function failure(status = 0) {
  return Object.assign(new Error('Credits unavailable'), { status });
}

async function load(site, grant, current, controller) {
  if (!configured || !current()) throw failure();
  if (grant.mode === 'wallet' && grant.binding !== await fingerprint(site.context)) throw failure(401);
  const expected = await fingerprint(grant.token + '|' + site.id);
  if (!current() || controller.signal.aborted) throw failure();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(API + '/credits/balance', {
      method: 'GET', headers: {
        Authorization: 'Bearer ' + grant.token, 'X-RBR-Session': grant.mode,
      },
      signal: controller.signal, cache: 'no-store', credentials: 'omit',
      redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw failure(response.status);
    const data = await response.json();
    if (!current() || controller.signal.aborted || data?.ok === false ||
        !Number.isSafeInteger(data?.balanceUnits) || data.balanceUnits < 0) throw failure();
    if (data.accountTag !== expected) throw failure(403);
    return data.balanceUnits;
  } finally { clearTimeout(timer); }
}

// The file view may use only its own wallet credential, never a read-only one.
export function loadDownloadBalance(token, isCurrent) {
  const { site, grants } = snapshot();
  const grant = grants.find(item => item.mode === 'wallet' && item.token === token);
  if (!grant) throw failure(401);
  return load(site, grant, isCurrent, new AbortController());
}

export const walletKey = keys.wallet;
export const canUseCredits = configured;

// The interval only compares local state. Same-tab login and logout do not
// fire a storage event. The server is queried on a new grant, page load,
// return from downloads, a credit change notice or a stale page regaining focus.
export function watchBalance(update, observeOnly = false) {
  let last, timer, controller, changeTimer, stopped = false, retry = false;
  let lastFetch = 0;

  function observe(force = false) {
    if (stopped) return;
    const next = snapshot();
    if (!force && next.key === last?.key && next.site.context === last.site.context) return;
    const previous = last;
    last = next;
    retry = false;
    controller?.abort();
    clearTimeout(timer);

    const { site, grants } = next;
    // On logout or account change discard only the old grants we observed.
    // Another login may already have written a replacement.
    if (previous?.site.context && site.status !== 'blocked' && previous.site.context !== site.context) {
      for (const old of previous.grants) {
        try {
          const saved = JSON.parse(window.sessionStorage.getItem(keys[old.mode]));
          if (saved?.token === old.token && saved.binding === old.binding) {
            window.sessionStorage.removeItem(keys[old.mode]);
          }
        } catch { /* A blocked storage area cannot provide access. */ }
      }
    }
    const current = () => !stopped && last === next && next.key === snapshot().key;
    const report = (phase, units) => update({ phase, units, current });
    if (site.status !== 'signed-in') { report(site.status); return; }
    const expiresAt = Math.min(site.expiresAt, ...grants.map(grant => grant.expiresAt));
    timer = setTimeout(() => observe(), Math.min(expiresAt - Date.now(), 2147483647));
    if (next.blocked) { report('blocked'); return; }
    if (!configured) { report('unavailable'); return; }
    if (!grants.length || observeOnly) { report('unlinked'); return; }
    lastFetch = Date.now();
    const task = new AbortController();
    controller = task;
    report('checking');
    // A React Strict Mode trial mount may be disposed before the first fetch.
    Promise.resolve().then(async () => {
      for (const grant of grants) {
        if (!current()) return;
        try {
          const units = await load(site, grant, current, task);
          if (current()) report('available', units);
          return;
        } catch (error) {
          if (!current()) return;
          if (error.status === 401 || error.status === 403) continue;
          retry = true;
          report('unavailable');
          return;
        }
      }
      if (current()) report('unlinked');
    });
  }

  const check = () => observe();
  const resume = event => observe(retry || event?.persisted === true ||
    (last?.grants.length > 0 && Date.now() - lastFetch >= 30000));
  // Other RBR views can signal a completed change. Ignore all event data.
  // Only a fresh server response may update the displayed amount.
  const changed = () => {
    if (observeOnly || changeTimer !== undefined) return;
    changeTimer = setTimeout(() => {
      changeTimer = undefined;
      observe(true);
    }, Math.max(0, 650 - (Date.now() - lastFetch)));
  };
  const visibility = () => { if (!document.hidden) resume(); };
  const events = [
    [window, 'storage', check], [window, 'focus', resume], [window, 'pageshow', resume],
    [window, 'rbr:credits-changed', changed], [window, 'online', resume], [document, 'visibilitychange', visibility],
  ];
  events.forEach(([target, name, listener]) => target.addEventListener(name, listener));
  const poll = window.setInterval(check, 500);
  observe();
  return () => {
    stopped = true;
    controller?.abort();
    clearTimeout(timer);
    clearTimeout(changeTimer);
    window.clearInterval(poll);
    events.forEach(([target, name, listener]) => target.removeEventListener(name, listener));
  };
}

// Format integer tenths without rounding a large balance through a float.
export function formatCredits(units) {
  const digits = String(units).padStart(2, '0');
  return digits.slice(0, -1) + '.' + digits.slice(-1);
}
