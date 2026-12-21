import React, { useEffect, useRef, useState } from 'react';
import { canSaveFile, fail, request, saveFile } from './tradeClient';
import { fingerprint, forgetDisplayedBalance, formatCredits, loadDownloadBalance, readSite, walletKey } from './creditBalance';

// This component is mounted only by an explicit request for pilot files.
// It never takes a balance-only credential or a website token for spending.
function savedWallet() {
  try { return window.sessionStorage.getItem(walletKey); }
  catch { return null; }
}

function discard(raw) {
  try {
    if (raw && raw === savedWallet()) window.sessionStorage.removeItem(walletKey);
  } catch { /* Storage access can be disabled at any time. */ }
}

export default function WalletDownload({ pilot, count, selection, rupees, columns, setTradeBusy }) {
  const [otp, setOtp] = useState('');
  const [challenge, setChallenge] = useState('');
  const [wait, setWait] = useState(0);
  const [mode, setMode] = useState('loading');
  const [balance, setBalance] = useState(null);
  const [owned, setOwned] = useState(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const record = useRef(null);
  const login = useRef(readSite());
  const lock = useRef(false);
  const mounted = useRef(true);
  const lifecycle = useRef(null);
  const timeout = useRef();
  const eligible = pilot && selection?.tradeType === 'EXPORTS' &&
    selection.filters?.country === 'Thailand' && Object.keys(selection.filters).length === 1 &&
    count === 1 && rupees === 18;

  function sameLogin() {
    return mounted.current && login.current.status === 'signed-in' &&
      login.current.context === readSite().context;
  }

  function current(session) {
    return sameLogin() && session && session === record.current &&
      session.expiresAt > Date.now() && session.raw === savedWallet();
  }

  function forget() {
    clearTimeout(timeout.current);
    record.current = null;
    setOtp('');
    setChallenge('');
    setBalance(null);
    setReview(false);
    setOwned(null);
    setProblem('');
    setMessage('');
    setMode('approval');
  }

  function check() {
    if (!mounted.current || !record.current || current(record.current)) return;
    forget();
  }

  async function run(label, action) {
    if (lock.current || !sameLogin()) return;
    lock.current = true;
    setTradeBusy(true);
    setBusy(label);
    setProblem('');
    setMessage('');
    try {
      await action();
    } catch (error) {
      if (!sameLogin()) return;
      if (record.current && (error.status === 401 || error.status === 403)) {
        discard(record.current.raw);
        forget();
        setProblem('Download access has expired or is unavailable for this account.');
      } else {
        check();
        setProblem(error.publicMessage || 'Request interrupted. Check your downloads before trying again.');
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy('');
        setTradeBusy(false);
      }
    }
  }

  async function call(session, path, body) {
    if (!current(session)) throw fail('Your download session has changed.');
    const result = await request(path, body, session.token);
    if (!current(session)) throw fail('Your download session has changed.');
    return result;
  }

  async function history(session) {
    setReview(false);
    setOwned(null);
    setBalance(null);
    // Before showing a file or spending, require the original site binding
    // and the server's account tag even for an existing Stage 5 grant.
    const units = await loadDownloadBalance(session.token, () => current(session));
    if (!current(session)) return;
    setBalance(units);
    const result = await call(session, '/trade/history', {});
    if (!current(session)) return;
    if (typeof result.purchased !== 'boolean') throw fail('Purchase history is unavailable.');
    setOwned(result.purchased);
  }

  async function activate(raw) {
    let session;
    try { session = JSON.parse(raw); } catch { session = null; }
    const binding = await fingerprint(login.current.context);
    if (!sameLogin() || raw !== savedWallet()) return;
    if (!session || typeof session.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(session.token) ||
        session.token === login.current.binding || !Number.isSafeInteger(session.expiresAt) ||
        session.expiresAt <= Date.now() || session.expiresAt > Date.now() + 900000 ||
        session.binding !== binding) {
      // Do not rebind a guest or a previous login's session.
      forget();
      return;
    }
    record.current = { token: session.token, expiresAt: session.expiresAt, raw };
    clearTimeout(timeout.current);
    timeout.current = setTimeout(check, session.expiresAt - Date.now());
    setMode('wallet');
    setChallenge('');
    await history(record.current);
  }

  function start() {
    const saved = savedWallet();
    if (saved) run('Checking your downloads…', () => activate(saved));
    else setMode('approval');
  }

  lifecycle.current = { start, check };
  useEffect(() => {
    let active = true;
    mounted.current = true;
    const observe = () => lifecycle.current.check();
    Promise.resolve().then(() => { if (active) lifecycle.current.start(); });
    window.addEventListener('storage', observe);
    window.addEventListener('focus', observe);
    window.addEventListener('pageshow', observe);
    const watch = window.setInterval(observe, 500);
    return () => {
      active = false;
      mounted.current = false;
      clearTimeout(timeout.current);
      window.clearInterval(watch);
      window.removeEventListener('storage', observe);
      window.removeEventListener('focus', observe);
      window.removeEventListener('pageshow', observe);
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

  function send() {
    if (wait || mode !== 'approval') return;
    run('Sending code…', async () => {
      // Only this explicit SMS action and its confirmation use the phone.
      // Both go to the existing pilot OTP service.
      const data = await request('/wallet/auth/send', { phone_number: login.current.id });
      if (!sameLogin()) return;
      if (typeof data.challenge !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(data.challenge)) {
        throw fail('Could not send the code.');
      }
      setWait(60);
      setOtp('');
      setChallenge(data.challenge);
      setMessage('Code sent. It expires in 5 minutes.');
    });
  }

  function verify() {
    if (!challenge || !/^\d{6}$/.test(otp) || mode !== 'approval') return;
    run('Checking your download access…', async () => {
      const before = savedWallet();
      const binding = await fingerprint(login.current.context);
      if (!sameLogin()) return;
      const startTime = Date.now();
      setOtp('');
      const data = await request('/wallet/auth/verify', { phone_number: login.current.id, challenge, otp });
      if (typeof data.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.token) ||
          data.token === login.current.binding || !Number.isSafeInteger(data.expiresIn) ||
          data.expiresIn <= 0 || data.expiresIn > 900) {
        throw fail('Download approval was unsuccessful.');
      }
      const expiresAt = startTime + data.expiresIn * 1000;
      const raw = JSON.stringify({ token: data.token, expiresAt, binding });
      if (!sameLogin() || expiresAt <= Date.now() || savedWallet() !== before) {
        request('/wallet/auth/logout', {}, data.token).catch(() => {});
        throw fail('Your session changed. Reopen pilot downloads.');
      }
      try {
        window.sessionStorage.setItem(walletKey, raw);
        if (savedWallet() !== raw) throw fail('Storage is unavailable.');
      } catch {
        request('/wallet/auth/logout', {}, data.token).catch(() => {});
        throw fail('Allow tab storage to access pilot downloads.');
      }
      await activate(raw);
    });
  }

  function logout() {
    run('Signing out…', async () => {
      const session = record.current;
      if (!session) return;
      forgetDisplayedBalance(login.current.context);
      discard(session.raw);
      forget();
      try { await request('/wallet/auth/logout', {}, session.token); }
      catch { throw fail('Signed out here. Your server session expires within 15 minutes.'); }
    });
  }

  const active = mode === 'wallet' && current(record.current);
  const signedIn = active && balance !== null;
  const ready = eligible && signedIn && owned === false && balance === 20 && !busy && canSaveFile();

  function download(again) {
    if (!pilot || !signedIn || (again ? owned !== true : !review || !ready)) return;
    run(again ? 'Retrieving your saved file…' : 'Confirming your download…', async () => {
      const session = record.current;
      setReview(false);
      // A lost response requires an authenticated history check before another review.
      setOwned(null);
      setBalance(null);
      // A debit may complete even if its HTTP response is lost. The next
      // successful history check will save the newly confirmed amount.
      if (!again) forgetDisplayedBalance(login.current.context);
      const data = again ? await call(session, '/trade/file', {}) :
        await call(session, '/trade/download', { selection, count, units: rupees, format: 'xlsx' });
      if (data.purchased !== true || typeof data.charged !== 'boolean' || (again && data.charged)) {
        throw fail('Purchase status is unclear. Check your downloads.');
      }
      try {
        await saveFile(data, () => current(session));
        if (current(session)) {
          setMessage((data.charged ? 'Spent 1.8 credits. ' : 'No additional credits spent. ') +
            'If your file does not open, use Download again.');
        }
      } finally {
        if (current(session)) await history(session);
      }
    });
  }

  if (!pilot || !sameLogin()) return null;
  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>Trade wallet pilot</h2>
        {active && <button type="button" className="rbr-trade-link" disabled={!!busy}
          onClick={logout}>Sign out of wallet</button>}
      </div>
      {mode === 'approval' && <>
        <p className="rbr-trade-muted rbr-wallet-help">
          To access pilot files, send a code to the mobile ending in {login.current.id.slice(-4)}.
          This step does not spend credits.
        </p>
        <form className="rbr-trade-verify" onSubmit={event => {
          event.preventDefault();
          if (!busy) { if (challenge) verify(); else send(); }
        }}>
          {challenge && <label>Six-digit code
            <input type="text" inputMode="numeric" autoComplete="one-time-code" value={otp}
              maxLength={6} disabled={!!busy} onChange={event => setOtp(event.target.value.replace(/\D/g, ''))} />
          </label>}
          {challenge && <button className="rbr-trade-primary" type="submit"
            disabled={!!busy || otp.length !== 6}>Verify code</button>}
          <button className="rbr-trade-outline" type={challenge ? 'button' : 'submit'}
            disabled={!!busy || !!wait} onClick={challenge ? send : undefined}>
            {wait ? 'Resend in ' + wait + 's' : challenge ? 'Resend code' : 'Send code'}
          </button>
        </form>
      </>}
      <div className="rbr-trade-feedback">
        <div role="status">{(busy || message) && <p>{busy || message}</p>}</div>
        {problem && <p role="alert" className="rbr-trade-error">{problem}</p>}
        {active && owned === null && !busy &&
          <button type="button" className="rbr-trade-link"
            onClick={() => run('Checking your downloads…', () => history(record.current))}>Check downloads</button>}
      </div>
      {signedIn && owned && <div className="rbr-trade-order">
        <div><strong>Purchased · Thailand export opportunity</strong>
          <small>1 record · 18 columns · Excel · No additional charge</small>
        </div>
        <button className="rbr-trade-outline" type="button" disabled={!!busy || !canSaveFile()}
          onClick={() => download(true)}>Download again</button>
      </div>}
      {signedIn && !canSaveFile() && <p className="rbr-trade-error">Use an up-to-date browser to download.</p>}
      {signedIn && <div className="rbr-trade-wallet">
        <small aria-live="polite">Available credits <strong>{formatCredits(balance)}</strong></small>
      </div>}
      {signedIn && owned === false && !eligible && <p className="rbr-trade-muted">
        Select Exports and Thailand, clear the other filters and search for one matching record.
      </p>}
      {owned === false && signedIn && eligible && <>
        <div className="rbr-trade-details">
          <div><small>Matching records</small><strong>1</strong></div>
          <div><small>Data fields</small>{columns}</div>
          <div><small>File format</small><strong>Excel</strong></div>
        </div>
        <div className="rbr-trade-purchase">
          <div>
            <small>Total Dataset Price</small>
            <strong className="rbr-trade-price">₹{rupees.toLocaleString('en-IN')}</strong>
          </div>
          <div>
            <button type="button" className="rbr-trade-outline" disabled={!ready || review}
              onClick={() => setReview(true)}>Download ({formatCredits(rupees)} credits)</button>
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
        {balance !== 20 && <p className="rbr-trade-error">This pilot requires the original 2.0 credit balance.</p>}
      </>}
    </section>
  );
}
