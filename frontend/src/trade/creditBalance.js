// The installer substitutes one API ID. A missing or malformed ID fails closed.
const API = 'https://6jfnc2zr0i.execute-api.ap-south-1.amazonaws.com';
const configured = /^https:\/\/[a-z0-9]{10}\.execute-api\.ap-south-1\.amazonaws\.com$/.test(API);
const keys = { balance: 'rbr.trade.balance.v1', wallet: 'rbr.india.trade.pilot.session.v1' };
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

function decode(part) {
  return JSON.parse(window.atob(part.replace(/-/g, '+').replace(/_/g, '/')));
}

// Navbar and TradePurchase read the same React Store. Store.js restores
// these individual keys and clears them on logout. A second tab can change
// them before this tab's header catches up. Fail closed during a mismatch.
// Identity is a display guard only. The server authorizes every balance read.
function browserSession(forBalance, viewer) {
  if (viewer !== undefined && !viewer?.isLogin) return { status: 'guest' };
  let token, id, phone, profile;
  try {
    const store = window.localStorage;
    if (store.getItem('isLogin') !== 'true') {
      return { status: viewer?.isLogin ? 'unlinked' : 'guest' };
    }
    token = store.getItem('authToken');
    id = store.getItem('userId');
    phone = store.getItem('userPhone');
    // The separate userInfo JSON can survive LOGOUT. Ignore it for display.
    // Retain the original additional profile checks for file access.
    if (!forBalance) profile = JSON.parse(store.getItem('userInfo') || 'null');
  } catch { return { status: 'blocked' }; }
  if (!token || token.length > 8192 || !id || id !== phone || !/^\+91[6-9][0-9]{9}$/.test(id)) {
    return { status: 'unlinked' };
  }
  if (viewer !== undefined && (viewer.isLogin !== true || viewer.token !== token ||
      viewer.userId !== id || viewer.phone !== phone)) return { status: 'unlinked' };
  if (!forBalance && (profile?.isLogin !== true || profile.token !== token ||
      profile.userId !== id || profile.phone !== phone)) return { status: 'unlinked' };
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !opaque(parts[2]) || decode(parts[0]).alg !== 'HS256') {
      return { status: 'unlinked' };
    }
    const claims = decode(parts[1]);
    if (claims.userId !== id || !Number.isSafeInteger(claims.exp) ||
        !Number.isSafeInteger(claims.exp * 1000)) return { status: 'unlinked' };
    const expiresAt = claims.exp * 1000;
    // The header's stored login state can outlast the site's JWT. Only a
    // separately active wallet session for this exact login can authorize
    // a balance read. A stale site token is never sent or used for a purchase.
    const expired = expiresAt <= Date.now();
    if (expired && !forBalance) {
      return { status: 'expired' };
    }
    return { status: expired ? 'wallet-only' : 'signed-in', id, binding: parts[2], expiresAt,
      // Keep the original WalletDownload fingerprint format.
      context: JSON.stringify([token, token, id]) };
  } catch { return { status: 'unlinked' }; }
}

// File and purchase views still require an unexpired website session.
export function readSite(viewer) {
  return browserSession(false, viewer);
}

export async function fingerprint(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

// One display-only snapshot per browser origin. It contains no reusable
// credential. The exact website login determines which snapshot can be read.
// Encryption helps prevent accidental disclosure. Scripts running on this
// origin have access to the website login too, so the result is never trusted.
const savedKey = 'rbr.trade.lastCredits.v1';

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
    if (Number.isSafeInteger(units) && units >= 0 && Number.isSafeInteger(checkedAt) &&
        checkedAt > 0 && checkedAt <= Date.now() + 60000) return { units, checkedAt };
  } catch { /* Different login, damaged record or local storage unavailable. */ }
  return null;
}

// Called by the file screen before a possible debit, even if its response
// is lost, and on explicit wallet sign-out. Never modify another login.
export function forgetDisplayedBalance(context) {
  if (context && context === readSite().context) clearStored(stored());
}

function parseGrant(raw, mode, site) {
  if (!raw || raw.length > 2048) return null;
  if (site.status !== 'signed-in' && !(site.status === 'wallet-only' && mode === 'wallet')) return null;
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

function snapshot(viewer) {
  const site = viewer === undefined ? readSite() : browserSession(true, viewer);
  if (!site.context) return { site, key: site.status, grants: [] };
  try {
    // Prefer the least privileged credential. Never copy a credential between
    // session keys, change a binding, or extend an original expiry.
    const grants = ['balance', 'wallet'].map(mode =>
      parseGrant(window.sessionStorage.getItem(keys[mode]), mode, site)).filter(Boolean);
    return { site, grants, key: JSON.stringify([site.context, site.status, grants]) };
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
    const data = await response.json().catch(() => { throw failure(422); });
    if (!current() || controller.signal.aborted || data?.ok === false ||
        !Number.isSafeInteger(data?.balanceUnits) || data.balanceUnits < 0) throw failure(422);
    if (data.accountTag !== expected) throw failure(403);
    return data.balanceUnits;
  } finally { clearTimeout(timer); }
}

// The file view may use only its own wallet credential, never a read-only one.
export function loadDownloadBalance(token, isCurrent) {
  const { site, grants } = snapshot();
  if (site.status !== 'signed-in') throw failure(401);
  const grant = grants.find(item => item.mode === 'wallet' && item.token === token);
  if (!grant) throw failure(401);
  const saved = stored();
  return load(site, grant, isCurrent, new AbortController()).then(async units => {
    if (isCurrent()) await remember(site, units, isCurrent, saved);
    if (!isCurrent()) throw failure(401);
    return units;
  }).catch(error => {
    if (isCurrent() && [401, 403, 422].includes(error.status)) clearStored(saved);
    throw error;
  });
}

export const walletKey = keys.wallet;
export const canUseCredits = configured;

function clearSuperseded(previous, site) {
  // The website can navigate home immediately on logout. Drop both tab
  // credentials even if the downloads view saved one after the last poll.
  // A mere difference between the header and storage is not a logout.
  try {
    const store = window.localStorage;
    if (store.getItem('isLogin') === 'false' && !store.getItem('authToken') &&
        !store.getItem('userId') && !store.getItem('userPhone')) {
      clearStored(stored());
      window.sessionStorage.removeItem(keys.balance);
      window.sessionStorage.removeItem(keys.wallet);
      return;
    }
  } catch { return; }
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
}

// React resubscribes when the header login changes. The local timer also
// observes newly issued independent grants without polling the server.
// Older consumers without a viewer keep the strict readSite() checks.
export function watchBalance(update, observeOnly = false, viewer) {
  let last, timer, controller, changeTimer, stopped = false, retry = false;
  let lastFetch = 0;

  function observe(force = false) {
    if (stopped) return;
    const next = snapshot(viewer);
    const track = !!viewer && !observeOnly && !!next.site.context;
    next.saved = track ? stored() : null;
    const same = next.key === last?.key && next.site.context === last.site.context;
    const externalChange = same && last.saved !== next.saved;
    if (!force && same && !externalChange) return;
    const previous = last;
    last = next;
    retry = false;
    controller?.abort();
    clearTimeout(timer);

    const { site, grants } = next;
    clearSuperseded(previous, site);
    const current = () => !stopped && last === next && next.key === snapshot(viewer).key &&
      (!track || stored() === next.saved);
    const report = (phase, units, checkedAt) => update({ phase, units, checkedAt, current });
    const discard = () => {
      if (track && current()) {
        clearStored(next.saved);
        next.saved = stored();
      }
    };
    async function fallback(phase) {
      if (!current()) return;
      const saved = track && next.saved && await recall(site, next.saved);
      if (!current()) return;
      if (saved) report('remembered', saved.units, saved.checkedAt);
      else report(phase);
    }

    if (!site.context) { report(site.status); return; }
    const deadlines = grants.map(grant => grant.expiresAt);
    if (site.status === 'signed-in') deadlines.push(site.expiresAt);
    if (deadlines.length) {
      timer = setTimeout(() => observe(), Math.min(Math.min(...deadlines) - Date.now(), 2147483647));
    }
    if (observeOnly) { report('unlinked'); return; }
    if (!configured) { report('unavailable'); return; }
    if (next.blocked || !grants.length) {
      fallback(next.blocked ? 'blocked' : 'unlinked');
      return;
    }
    // A different tab may be in the middle of a debit. Do not re-save
    // a pre-debit amount. Recheck when that tab confirms or on next focus.
    if (externalChange && !next.saved && !force) {
      retry = true;
      report('unlinked');
      return;
    }
    lastFetch = Date.now();
    const task = new AbortController();
    controller = task;
    report('checking');
    Promise.resolve().then(async () => {
      for (const grant of grants) {
        if (!current()) return;
        try {
          const units = await load(site, grant, current, task);
          // A read triggered solely by another tab's save must not bounce
          // another write back to that tab.
          if (track && current() && !externalChange) {
            next.saved = await remember(site, units, current, next.saved);
          }
          if (current()) report('available', units);
          return;
        } catch (error) {
          if (!current()) return;
          if (error.status === 401 || error.status === 403) {
            discard();
            continue;
          }
          const transient = !error.status || error.status === 408 || error.status === 429 || error.status >= 500;
          if (!transient) discard();
          retry = true;
          await fallback('unavailable');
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
    if (viewer && browserSession(true, viewer).context) {
      controller?.abort();
      clearStored(stored());
      // Invalidate outstanding reads before a delayed refresh. Even a
      // response arriving after an abort may contain the old amount.
      last = undefined;
      update({ phase: 'checking', current: () => false });
    }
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
    // LOGOUT can unmount the trade page in the same render as navigation.
    // Preserve a grant across a normal page change or Strict Mode remount.
    clearSuperseded(last, snapshot(viewer).site);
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
