import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Login from '../components/Login';
import { readSiteWallet, watchSiteWallet, getSiteBalance } from '../components/siteWallet';
import PilotPurchase from './PilotPurchase';

const unavailable = 'We couldn’t retrieve your balance. Please try again later.';
const signInAgain = 'Please sign in again to check your balance.';

export default function TradePurchase(props) {
  const { pilot = false, count, rupees, columns } = props;
  const [balance, setBalance] = useState(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState('');
  const [showLogin, setShowLogin] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const checkButton = useRef(null);
  const observed = useRef({});
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (restoreFocus.current && !showLogin && !checking) {
      restoreFocus.current = false;
      checkButton.current?.focus({ preventScroll: true });
    }
  }, [showLogin, checking]);

  useEffect(() => {
    observed.current = readSiteWallet();
    const stop = watchSiteWallet(next => {
      const prior = observed.current;
      if (next.status !== prior.status || next.token !== prior.token) {
        // Drop a previous customer's data, including any response still in flight.
        generation.current += 1;
        const interrupted = pending.current && next.status === 'reauth';
        pending.current = false;
        setBalance(null);
        setChecking(false);
        setProblem(interrupted ? signInAgain : '');
        setShowDownloads(false);
      }
      observed.current = next;
    });
    return () => {
      generation.current += 1;
      stop();
    };
  }, []);

  function closeLogin() {
    restoreFocus.current = true;
    setShowLogin(false);
  }

  async function checkBalance(resuming = false) {
    if (pending.current) return;
    const session = readSiteWallet();
    setProblem('');
    setBalance(null);
    if (session.status === 'guest' || session.status === 'reauth' || session.status === 'error') {
      if (resuming) {
        setProblem(session.status === 'error'
          ? 'You’re signed in. Balance access is temporarily unavailable. Try Check balance again later.'
          : signInAgain);
      } else {
        setRenewing(session.status !== 'guest');
        setShowLogin(true);
      }
      return;
    }
    if (session.status === 'restricted') {
      setProblem('Wallet access is currently limited to the pilot account.');
      return;
    }
    if (session.status !== 'ready' || !session.token) {
      setProblem('Balance checks are unavailable for this session. Please sign in again later.');
      return;
    }
    observed.current = session;
    const ticket = ++generation.current;
    pending.current = true;
    setChecking(true);
    try {
      const units = await getSiteBalance(session);
      const current = readSiteWallet();
      if (ticket !== generation.current || current.status !== 'ready' ||
          current.token !== session.token) return;
      if (!Number.isSafeInteger(units) || units < 0) throw new Error('Invalid balance');
      setBalance(units);
    } catch (error) {
      if (ticket !== generation.current) return;
      if (error.status === 401) setProblem(signInAgain);
      else setProblem(unavailable);
    } finally {
      if (ticket === generation.current) {
        pending.current = false;
        setChecking(false);
      }
    }
  }

  // Only an explicit download action can mount the separate spending controls.
  // The read-only site credential never reaches the download client.
  if (pilot && showDownloads) {
    return <PilotPurchase {...props} onClose={() => setShowDownloads(false)} />;
  }

  const balanceDisplay = (
    <div className="rbr-trade-wallet">
      <small aria-live="polite" aria-atomic="true">
        Available credits{checking ? ' · Checking…' :
          balance !== null && <> <strong>{(balance / 10).toFixed(1)}</strong></>}
      </small>
      <button type="button" className="rbr-trade-link rbr-wallet-check" ref={checkButton}
        disabled={checking || showLogin} onClick={() => checkBalance()}>
        {balance === null ? 'Check balance' : 'Refresh balance'}
      </button>
      {!pilot && <button type="button" className="rbr-trade-mini" disabled>+ Purchase Credits</button>}
    </div>
  );

  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>{pilot ? 'Trade wallet pilot' : 'Complete Dataset Details'}</h2>
      </div>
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
            <button type="button" className="rbr-trade-outline" disabled>
              Download ({(rupees / 10).toFixed(1)} credits)
            </button>
            {balanceDisplay}
          </div>
        </div>
      </>}
      {problem && <p role="alert" className="rbr-trade-error">{problem}</p>}
      {pilot ? <div className="rbr-trade-actions">
        <button type="button" className="rbr-trade-link" disabled={checking || showLogin}
          onClick={() => {
            setBalance(null);
            setProblem('');
            setShowDownloads(true);
          }}>Unlock pilot downloads</button>
      </div> : <p className="rbr-trade-muted rbr-trade-purchase-note">
        Wallet balance checks are available to pilot users. Public purchases and downloads are still disabled.
      </p>}
      {showLogin && createPortal(
        <Login onClose={closeLogin} renewingBalance={renewing} onAuthenticated={() => {
          closeLogin();
          checkBalance(true);
        }} />,
        document.body
      )}
    </section>
  );
}
