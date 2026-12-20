import React, { useEffect, useRef, useState } from 'react';
import { canSaveFile, fail, request, saveFile } from './tradeClient';

// The pilot issues a short-lived opaque bearer. Only that API can authorize
// access. Keep the original deadline, and always fetch fresh wallet data.
const walletKey = 'rbr.india.trade.pilot.session.v1';
const maxLifetime = 900000;
const validToken = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);

function readSession() {
  try { return window.sessionStorage.getItem(walletKey); }
  catch { return null; }
}

function clearSession() {
  try { window.sessionStorage.removeItem(walletKey); }
  catch { /* Private storage may be disabled. */ }
}

function saveSession(record) {
  try {
    window.sessionStorage.setItem(walletKey, JSON.stringify(record));
    return true;
  } catch {
    clearSession();
    return false;
  }
}

// Read existing RBR sign-in state only to detect account changes. Never
// forward it to the wallet API or write any of the site's login fields.
function siteContext() {
  try {
    const store = window.localStorage;
    const info = JSON.parse(store.getItem('userInfo') || 'null');
    const signedOut = store.getItem('isLogin') === 'false' || info?.isLogin === false;
    const auth = store.getItem('authToken');
    if (signedOut || (!auth && !info?.token)) return 'guest';
    // Removing either sign-in field must invalidate a previous account's session.
    return JSON.stringify([auth, info?.token, info?.userId || info?.phone || store.getItem('userId')]);
  } catch { return null; }
}

async function fingerprint(context) {
  if (context === null) return null;
  try {
    const bytes = new TextEncoder().encode(context);
    const hash = await window.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

const credits = units => (units / 10).toFixed(1) + ' credits';
function normalizeMobile(raw) {
  const value = raw.replace(/[\s()-]/g, '');
  return value.startsWith('+91') ? value : '+91' + value;
}

// Older pages render this component only on the pilot route and omit the flag.
function pilotRoute() {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tradePilot') === '1';
}

export default function TradePurchase({ pilot = pilotRoute(), count, selection, rupees, columns, setTradeBusy }) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [challenge, setChallenge] = useState('');
  const [wait, setWait] = useState(0);
  const [hasSession, setHasSession] = useState(false);
  const [inspected, setInspected] = useState(false);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const [balance, setBalance] = useState(null);
  const [owned, setOwned] = useState(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const token = useRef('');
  const account = useRef(null);
  const deadline = useRef(0);
  const persisted = useRef(false);
  const lifecycle = useRef();
  const expiry = useRef();
  const locked = useRef(false);
  const mounted = useRef(true);
  const thailandOnly = selection.tradeType === 'EXPORTS' && Object.keys(selection.filters).length === 1 &&
    selection.filters.country === 'Thailand';
  const eligible = pilot && thailandOnly && count === 1 && rupees === 18;
  const restoring = !inspected && Boolean(readSession());
  const signedIn = hasSession && balance !== null;
  const ready = eligible && signedIn && owned === false && balance === 20 && !busy && canSaveFile();

  lifecycle.current = { restore, checkSession };
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    const check = () => { if (!disposed) lifecycle.current.checkSession(); };
    // Defer the lookup so a Strict Mode trial mount cannot start a second request.
    const saved = readSession();
    if (saved) {
      Promise.resolve().then(() => {
        if (!disposed) lifecycle.current.restore(saved);
      });
    } else {
      setInspected(true);
    }
    window.addEventListener?.('storage', check);
    window.addEventListener?.('focus', check);
    window.addEventListener?.('pageshow', check);
    // Same-tab header sign-out does not emit the browser storage event.
    const watch = window.setInterval?.(check, 1000);
    return () => {
      disposed = true;
      mounted.current = false;
      token.current = '';
      clearTimeout(expiry.current);
      window.clearInterval?.(watch);
      window.removeEventListener?.('storage', check);
      window.removeEventListener?.('focus', check);
      window.removeEventListener?.('pageshow', check);
    };
  }, []);

  useEffect(() => {
    if (!eligible) setReview(false);
  }, [eligible]);

  useEffect(() => {
    if (!wait) return undefined;
    const timer = setTimeout(() => setWait(n => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  function forget(removeSaved = true) {
    if (removeSaved) clearSession();
    token.current = '';
    account.current = null;
    deadline.current = 0;
    persisted.current = false;
    clearTimeout(expiry.current);
    setHasSession(false);
    setMemoryOnly(false);
    setPanelOpen(false);
    setProblem('');
    setChallenge('');
    setOtp('');
    setPhone('');
    setOwned(null);
    setBalance(null);
    setReview(false);
    setMessage('');
  }

  function checkSession() {
    if (!mounted.current || !token.current) return false;
    if (persisted.current) {
      // A tab can return to a page frozen before the user signed out.
      let saved;
      try { saved = JSON.parse(readSession()); } catch { saved = null; }
      if (saved?.token !== token.current || saved.expiresAt !== deadline.current) {
        forget(false);
        return false;
      }
    }
    const changed = siteContext() !== account.current;
    if (!changed && deadline.current > Date.now()) return true;
    const oldToken = token.current;
    forget();
    if (changed) request('/wallet/auth/logout', {}, oldToken).catch(() => {});
    setProblem(changed ? 'The website account changed. Verify this wallet again.' :
      'Your wallet session expired. Verify again to check your balance.');
    return false;
  }

  function activate(record, context, saved) {
    token.current = record.token;
    account.current = context;
    deadline.current = record.expiresAt;
    persisted.current = saved;
    setMemoryOnly(!saved);
    clearTimeout(expiry.current);
    expiry.current = setTimeout(checkSession, record.expiresAt - Date.now());
    setHasSession(true);
    setPhone('');
    setChallenge('');
  }

  function restore(saved) {
    run('Checking your wallet…', async () => {
      try {
        let record;
        try { record = JSON.parse(saved); } catch { record = null; }
        const context = siteContext();
        const tag = await fingerprint(context);
        if (!mounted.current || saved !== readSession()) return;
        const remaining = record?.expiresAt - Date.now();
        if (!tag || tag !== record?.binding || context !== siteContext() ||
            !validToken(record?.token) || !Number.isSafeInteger(record?.expiresAt) ||
            remaining <= 0 || remaining > maxLifetime) {
          clearSession();
          return;
        }
        activate(record, context, true);
        await refresh();
      } finally {
        if (mounted.current) setInspected(true);
      }
    });
  }

  async function run(label, action) {
    if (locked.current || !mounted.current) return;
    locked.current = true;
    setTradeBusy(true);
    setBusy(label);
    setMessage('');
    setProblem('');
    try {
      await action();
    } catch (error) {
      if (!mounted.current) return;
      if ((error.status === 401 || error.status === 403) && token.current) forget();
      setProblem(error.publicMessage || 'Connection interrupted. Refresh your wallet before trying again.');
    } finally {
      locked.current = false;
      setTradeBusy(false);
      if (mounted.current) setBusy('');
    }
  }

  async function call(path, body) {
    const session = token.current;
    if (!session || !checkSession()) throw fail('Verify your mobile number again.');
    const result = await request(path, body, session);
    if (session !== token.current || !checkSession()) throw fail('Session expired. Sign in to check your wallet.');
    return result;
  }

  async function refresh() {
    setReview(false);
    setBalance(null);
    setOwned(previous => previous === true ? true : null);
    // Wallet authentication and balance work independently of trade-file history.
    let wallet;
    try {
      wallet = await call('/wallet/balance');
    } catch (error) {
      if (error.status === 401 || error.status === 403 || !token.current) throw error;
      throw fail('Balance unavailable. Select Refresh wallet to try again.');
    }
    if (!Number.isSafeInteger(wallet.balanceUnits) || wallet.balanceUnits < 0) {
      throw fail('Unable to verify the balance. Refresh your wallet.');
    }
    setBalance(wallet.balanceUnits);
    if (!pilot) return;
    try {
      const history = await call('/trade/history', {});
      if (typeof history.purchased !== 'boolean') throw fail('Invalid history response.');
      setOwned(previous => previous === true || history.purchased);
    } catch {
      if (!token.current) return;
      // Keep a verified balance visible, while blocking any new purchase.
      throw fail('Purchase history is unavailable. Select Refresh wallet to check it again.');
    }
  }

  function send() {
    run('Sending code…', async () => {
      const phoneNumber = normalizeMobile(phone);
      if (!/^\+91[6-9][0-9]{9}$/.test(phoneNumber)) throw fail('Enter a valid Indian mobile number.');
      const data = await request('/wallet/auth/send', { phone_number: phoneNumber });
      if (!mounted.current) return;
      if (!/^[a-zA-Z0-9_-]{32}$/.test(data.challenge)) throw fail('The verification code could not be sent.');
      setWait(60);
      setOtp('');
      setChallenge(data.challenge);
      setMessage('Code sent. It expires in 5 minutes.');
    });
  }

  function verify() {
    run('Checking your wallet…', async () => {
      const body = { phone_number: normalizeMobile(phone), challenge, otp };
      setOtp('');
      const context = siteContext();
      const started = Date.now();
      const data = await request('/wallet/auth/verify', body);
      if (!mounted.current) return;
      if (!validToken(data.token) || !Number.isSafeInteger(data.expiresIn) || data.expiresIn <= 0) {
        throw fail('Unable to verify your session. Request another code.');
      }
      const expiresAt = started + Math.min(maxLifetime, data.expiresIn * 1000);
      const binding = await fingerprint(context);
      if (!mounted.current) return;
      if (context !== siteContext() || expiresAt <= Date.now()) {
        request('/wallet/auth/logout', {}, data.token).catch(() => {});
        forget();
        throw fail('Your session changed. Please verify again.');
      }
      const record = { token: data.token, expiresAt, binding };
      activate(record, context, Boolean(binding && saveSession(record)));
      await refresh();
    });
  }

  function logout() {
    run('Signing out…', async () => {
      const oldToken = token.current;
      // Local sign-out takes effect even if the page reloads during the request.
      forget();
      try {
        if (oldToken) await request('/wallet/auth/logout', {}, oldToken);
      } catch {
        throw fail('Signed out here. Your server session expires within 15 minutes.');
      }
    });
  }

  function download(again) {
    if (!pilot || !signedIn || (again ? owned !== true : (!review || !ready))) return;
    run(again ? 'Retrieving your saved file…' : 'Confirming your download…', async () => {
      const session = token.current;
      setReview(false);
      if (!again) {
        // A lost response requires an authenticated history check before another review.
        setOwned(null);
        setBalance(null);
      }
      const data = again ? await call('/trade/file', {}) :
        await call('/trade/download', { selection, count, units: rupees, format: 'xlsx' });
      if (data.purchased !== true || typeof data.charged !== 'boolean' || (again && data.charged)) {
        throw fail('Purchase status is unclear. Refresh your wallet.');
      }
      setOwned(true);
      try {
        await saveFile(data, () => token.current === session && checkSession());
        setMessage((data.charged ? 'Spent 1.8 credits. ' : 'No additional credits spent. ') +
          'If your file does not open, use Download again.');
      } finally {
        if (token.current === session) await refresh();
      }
    });
  }

  const verifyOpen = !restoring && !hasSession && (pilot || panelOpen);
  const balanceDisplay = (
    <div className="rbr-trade-wallet">
      <small aria-live="polite" aria-atomic="true">
        Available credits{(hasSession || restoring) && (balance === null
          ? (busy || restoring ? ' · Checking…' : ' · Unavailable')
          : <> <strong>{(balance / 10).toFixed(1)}</strong></>)}
      </small>
      {!restoring && !hasSession && !pilot && <button type="button" className="rbr-trade-link rbr-wallet-check"
        aria-expanded={panelOpen} aria-controls="rbr-wallet-verify" disabled={!!busy}
        onClick={() => panelOpen ? forget() : setPanelOpen(true)}>
        {panelOpen ? 'Close' : 'Check balance'}
      </button>}
      {verifyOpen && pilot && <small>Verify your mobile to view</small>}
      {!pilot && <button type="button" className="rbr-trade-mini" disabled>+ Purchase Credits</button>}
    </div>
  );

  const verification = (
    <div id="rbr-wallet-verify" hidden={!verifyOpen}>
      {verifyOpen && <p className="rbr-trade-muted rbr-wallet-help">
        Verify once for this tab. You can refresh the page during the 15-minute wallet session.
      </p>}
      {verifyOpen && <form className="rbr-trade-verify" onSubmit={event => {
        event.preventDefault();
        if (busy) return;
        if (challenge && /^\d{6}$/.test(otp)) verify();
        if (!challenge && !wait) send();
      }}>
        <label>Approved mobile number
          <input type="tel" autoComplete="tel" value={phone} placeholder="+91" maxLength={18}
            disabled={!!challenge || !!busy} onChange={event => setPhone(event.target.value)} />
        </label>
        {challenge && <label>Six-digit code
          <input type="text" inputMode="numeric" autoComplete="one-time-code" value={otp} maxLength={6}
            disabled={!!busy} onChange={event => setOtp(event.target.value.replace(/\D/g, ''))} />
        </label>}
        {challenge && <button className="rbr-trade-primary" type="submit" disabled={!!busy || otp.length !== 6}>
          Verify code
        </button>}
        <button className="rbr-trade-outline" type={challenge ? 'button' : 'submit'} disabled={!!busy || !!wait}
          onClick={challenge ? send : undefined}>
          {wait ? 'Resend in ' + wait + 's' : challenge ? 'Resend code' : 'Send code'}
        </button>
        {challenge && <button className="rbr-trade-link" type="button" disabled={!!busy}
          onClick={() => { forget(); setPanelOpen(true); }}>
          Change number
        </button>}
      </form>}
    </div>
  );

  const feedback = (
    <div className="rbr-trade-feedback">
      <div role="status">{(busy || message) && <p>{busy || message}</p>}</div>
      {problem && <p role="alert" className="rbr-trade-error">{problem}</p>}
      {hasSession && memoryOnly && <p className="rbr-trade-muted">
        This browser couldn’t save your wallet session. Refreshing will require a new code.
      </p>}
    </div>
  );

  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>{pilot ? 'Trade wallet pilot' : 'Complete Dataset Details'}</h2>
        {hasSession && <div className="rbr-wallet-menu">
          <button type="button" className="rbr-trade-link" disabled={!!busy}
            onClick={() => run('Checking your wallet…', refresh)}>Refresh wallet</button>
          <button type="button" className="rbr-trade-link" disabled={!!busy} onClick={logout}>Sign out of wallet</button>
        </div>}
      </div>
      {pilot && !owned && <p className="rbr-trade-muted">
        {!thailandOnly ? 'Select Exports and Thailand, leave the other filters clear and search.' :
          count !== null && count !== 1 ? 'The pilot pauses purchases unless exactly one Thailand record matches.' :
          'This pilot covers one export opportunity in Thailand.'}
      </p>}
      {pilot && verification}
      {pilot && feedback}
      {pilot && owned && <div className="rbr-trade-order">
        <div><strong>Purchased · Thailand export opportunity</strong>
          <small>1 record · 18 columns · Excel · No additional charge</small>
        </div>
        <button className="rbr-trade-outline" type="button" disabled={!signedIn || !!busy || !canSaveFile()}
          onClick={() => download(true)}>Download again</button>
      </div>}
      {pilot && signedIn && !canSaveFile() && <p className="rbr-trade-error">Open the secure site in an up-to-date browser to download.</p>}
      {count === null ? balanceDisplay : <>
        <div className="rbr-trade-details">
          <div><small>Matching records</small><strong>{count.toLocaleString('en-IN')}</strong></div>
          <div><small>Data fields</small>{columns}</div>
          <div><small>File format</small><strong>{pilot ? 'Excel' : 'Excel / CSV'}</strong></div>
        </div>
        <div className="rbr-trade-purchase">
          <div>
            <small>Total Dataset Price</small>
            <strong className="rbr-trade-price">₹{rupees.toLocaleString('en-IN')}</strong>
            <button type="button" className="rbr-trade-primary" disabled>Buy &amp; Download</button>
            <small>{pilot ? 'This pilot accepts wallet credits only.' : 'Online payment is not yet enabled.'}</small>
          </div>
          <div>
            <button type="button" className="rbr-trade-outline" disabled={!ready || review}
              onClick={() => setReview(true)}>Download ({credits(rupees)})</button>
            {balanceDisplay}
          </div>
        </div>
        {review && ready && <div className="rbr-trade-review">
          <h3>Confirm wallet purchase</h3>
          <p>Thailand · 1 export opportunity · 18 columns · Excel</p>
          <p>Your balance will change from 2.0 to 0.2 credits. You can download the saved file again for free.</p>
          <div className="rbr-trade-actions">
            <button type="button" className="rbr-trade-link" onClick={() => setReview(false)}>Cancel</button>
            <button type="button" className="rbr-trade-primary" onClick={() => download(false)}>
              Spend 1.8 credits and download
            </button>
          </div>
        </div>}
        {eligible && owned === false && balance !== null && balance !== 20 &&
          <p className="rbr-trade-error">This test requires the original 2.0 credit balance. Refresh your wallet.</p>}
      </>}
      {!pilot && verification}
      {!pilot && feedback}
      {!pilot && <p className="rbr-trade-muted rbr-trade-purchase-note">
        Wallet balance checks are available to pilot users. Public purchases and downloads are still disabled.
      </p>}
    </section>
  );
}
