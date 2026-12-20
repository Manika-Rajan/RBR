import React, { useEffect, useRef, useState } from 'react';
import { canSaveFile, fail, request, saveFile } from './tradeClient';

const credits = units => (units / 10).toFixed(1) + ' credits';
function normalizeMobile(raw) {
  const value = raw.replace(/[\s()-]/g, '');
  return value.startsWith('+91') ? value : '+91' + value;
}

export default function TradePurchase({ pilot = false, count, selection, rupees, columns, setTradeBusy }) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [challenge, setChallenge] = useState('');
  const [wait, setWait] = useState(0);
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState(null);
  const [owned, setOwned] = useState(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const token = useRef('');
  const expiry = useRef();
  const locked = useRef(false);
  const mounted = useRef(true);
  const thailandOnly = selection.tradeType === 'EXPORTS' && Object.keys(selection.filters).length === 1 &&
    selection.filters.country === 'Thailand';
  const eligible = pilot && thailandOnly && count === 1 && rupees === 18;
  const ready = eligible && signedIn && owned === false && balance === 20 && !busy && canSaveFile();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      token.current = '';
      clearTimeout(expiry.current);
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

  function forget() {
    token.current = '';
    clearTimeout(expiry.current);
    setSignedIn(false);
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
      if (error.status === 401 && token.current) forget();
      setProblem(error.publicMessage || 'Connection interrupted. Refresh your wallet before trying again.');
    } finally {
      locked.current = false;
      setTradeBusy(false);
      if (mounted.current) setBusy('');
    }
  }

  async function call(path, body) {
    const session = token.current;
    if (!session) throw fail('Verify your mobile number again.');
    const result = await request(path, body, session);
    if (!mounted.current || session !== token.current) throw fail('Session expired. Sign in to check your wallet.');
    return result;
  }

  async function refresh() {
    setReview(false);
    setBalance(null);
    setOwned(previous => previous === true ? true : null);
    // Wallet authentication and balance work independently of trade-file history.
    const wallet = await call('/wallet/balance');
    if (!Number.isSafeInteger(wallet.balanceUnits) || wallet.balanceUnits < 0) {
      throw fail('Unable to verify the balance. Refresh your wallet.');
    }
    setBalance(wallet.balanceUnits);
    if (!pilot) return;
    try {
      const history = await call('/trade/history', {});
      if (typeof history.purchased !== 'boolean') throw fail('Invalid history response.');
      setOwned(previous => previous === true || history.purchased);
    } catch (error) {
      if (error.status === 401) throw error;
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
      const data = await request('/wallet/auth/verify', body);
      if (!mounted.current) return;
      if (!/^[a-zA-Z0-9_-]{43}$/.test(data.token) || !Number.isSafeInteger(data.expiresIn) || data.expiresIn <= 0) {
        throw fail('Unable to verify your session. Request another code.');
      }
      token.current = data.token;
      setSignedIn(true);
      setPhone('');
      setChallenge('');
      expiry.current = setTimeout(() => {
        forget();
        setProblem('Your wallet session expired. Verify again to check your balance.');
      }, Math.min(900, data.expiresIn) * 1000);
      await refresh();
    });
  }

  function logout() {
    run('Signing out…', async () => {
      try {
        await call('/wallet/auth/logout', {});
      } catch {
        throw fail('Signed out here. Your server session expires within 15 minutes.');
      } finally {
        forget();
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
        await saveFile(data, () => mounted.current && token.current === session);
        setMessage((data.charged ? 'Spent 1.8 credits. ' : 'No additional credits spent. ') +
          'If your file does not open, use Download again.');
      } finally {
        if (token.current === session) await refresh();
      }
    });
  }

  const verifyOpen = !signedIn && (pilot || panelOpen);
  const balanceDisplay = (
    <div className="rbr-trade-wallet">
      <small aria-live="polite" aria-atomic="true">
        Available credits{signedIn && (balance === null
          ? (busy ? ' · Checking…' : ' · Unavailable')
          : <> <strong>{(balance / 10).toFixed(1)}</strong></>)}
      </small>
      {!signedIn && !pilot && <button type="button" className="rbr-trade-link rbr-wallet-check"
        aria-expanded={panelOpen} aria-controls="rbr-wallet-verify" disabled={!!busy}
        onClick={() => panelOpen ? forget() : setPanelOpen(true)}>
        {panelOpen ? 'Close' : 'Check balance'}
      </button>}
      {!signedIn && pilot && <small>Verify your mobile to view</small>}
      {!pilot && <button type="button" className="rbr-trade-mini" disabled>+ Purchase Credits</button>}
    </div>
  );

  const verification = (
    <div id="rbr-wallet-verify" hidden={!verifyOpen}>
      {verifyOpen && <p className="rbr-trade-muted rbr-wallet-help">
        Wallet access requires a separate SMS code for the approved mobile number. Checking your balance is free.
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
    </div>
  );

  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>{pilot ? 'Trade wallet pilot' : 'Complete Dataset Details'}</h2>
        {signedIn && <div className="rbr-wallet-menu">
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
        <button className="rbr-trade-outline" type="button" disabled={!!busy || !canSaveFile()}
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
