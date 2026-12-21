import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { canUseCredits, formatCredits, readSite, watchBalance } from './creditBalance';
import { Store } from '../Store';
import WalletDownload from './WalletDownload';

function pilotRoute() {
  return typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('tradePilot') === '1';
}

export default function TradePurchase(props) {
  const { pilot = pilotRoute(), count, selection, rupees, columns } = props;
  // Use exactly the Store that Navbar.jsx renders. Profile name changes
  // should not initiate a second request or determine wallet ownership.
  const store = useContext(Store);
  const { isLogin = false, userId, phone, token } = store?.state?.userInfo || {};
  const viewer = useMemo(() => ({ isLogin, userId, phone, token }),
    [isLogin, userId, phone, token]);
  const [view, setView] = useState({ phase: 'checking' });
  const [downloads, setDownloads] = useState(0);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const flow = useRef(0);
  const account = useRef(null);
  const parentBusy = useRef(props.setTradeBusy);
  const pending = useRef(false);
  parentBusy.current = props.setTradeBusy;

  useEffect(() => {
    const stop = watchBalance(next => {
      const site = readSite(viewer);
      if (downloads && (site.context !== account.current || next.phase === 'blocked')) {
        flow.current += 1;
        account.current = null;
        setDownloads(0);
        setDownloadBusy(false);
      }
      setView({ ...next, viewer });
    }, Boolean(downloads), viewer);
    return () => {
      stop();
      if (pending.current) {
        pending.current = false;
        parentBusy.current?.(false);
      }
    };
  }, [downloads, viewer]);

  const site = readSite(viewer);
  // Check a live snapshot on render too. A request can finish just before a
  // logout, account change, expiry or a tab returning from the back cache.
  // Display follows the independent server check. Keep download access
  // tied to the stricter website and wallet rules below.
  const phase = !isLogin ? 'guest' :
    view.viewer === viewer && view.current?.() ? view.phase : 'checking';
  const verified = phase === 'available';
  // A remembered amount is for display only. Only 'available' can qualify
  // for live pilot download checks below.
  const remembered = phase === 'remembered';
  const checking = phase === 'checking';
  const eligible = pilot && selection?.tradeType === 'EXPORTS' &&
    selection.filters?.country === 'Thailand' && Object.keys(selection.filters).length === 1 &&
    count === 1 && rupees === 18;
  const canOpen = pilot && canUseCredits && site.status === 'signed-in' &&
    phase !== 'blocked' && !checking && !downloadBusy;
  const canStart = canOpen && eligible && verified && view.units === 20;

  function openDownload() {
    if (!canOpen || pending.current || !view.current?.() || readSite(viewer).context !== site.context) return;
    account.current = site.context;
    flow.current += 1;
    setDownloads(flow.current);
  }

  function trackTradeBusy(value) {
    // A previous account's request may settle after the new screen opens.
    if (downloads !== flow.current) return;
    pending.current = value;
    setDownloadBusy(value);
    parentBusy.current?.(value);
  }

  // No SMS, file action or charge is triggered by a balance lookup.
  if (pilot && downloads && site.context && site.context === account.current) {
    return <>
      <div className="rbr-trade-actions">
        <button type="button" className="rbr-trade-link" disabled={downloadBusy} onClick={() => {
          if (pending.current) return;
          flow.current += 1;
          account.current = null;
          setDownloads(0);
        }}>Back to balance</button>
      </div>
      <WalletDownload {...props} pilot setTradeBusy={trackTradeBusy} />
    </>;
  }

  const showCreditLine = phase !== 'unlinked' && phase !== 'expired';
  const balanceDisplay = pilot && !showCreditLine ? null : (
    <div className="rbr-trade-wallet">
      {showCreditLine && <small aria-live="polite" aria-atomic="true">
        {(verified || remembered) && <>Available credits <strong>{formatCredits(view.units)}</strong></>}
        {remembered && <> · Last checked <time dateTime={new Date(view.checkedAt).toISOString()}>
          {new Date(view.checkedAt).toLocaleString('en-IN', {
            day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
          })}
        </time></>}
        {checking && 'Checking credits…'}
        {phase === 'guest' && 'Log in to view credits.'}
        {phase === 'unavailable' && 'Credit balance temporarily unavailable.'}
        {phase === 'blocked' && 'Browser storage is unavailable.'}
      </small>}
      {!pilot && <button type="button" className="rbr-trade-mini" disabled>+ Purchase Credits</button>}
    </div>
  );

  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>{pilot ? 'Trade wallet pilot' : 'Complete Dataset Details'}</h2>
      </div>
      {pilot && <p className="rbr-trade-muted">
        {eligible || count === null ? 'This pilot covers one export opportunity in Thailand.' :
          'Select Exports and Thailand, clear the other filters and search for one matching record.'}
      </p>}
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
            <button type="button" className="rbr-trade-outline" disabled={!canStart}
              onClick={() => { if (canStart) openDownload(); }}>
              Download ({formatCredits(rupees)} credits)
            </button>
            {balanceDisplay}
          </div>
        </div>
      </>}
      {pilot && canOpen && !canStart && <div className="rbr-trade-actions">
        <button type="button" className="rbr-trade-link" onClick={openDownload}>Pilot downloads</button>
        <small className="rbr-trade-muted">Access the pilot file or retrieve an earlier purchase.</small>
      </div>}
      {!pilot && <p className="rbr-trade-muted rbr-trade-purchase-note">
        Online purchases and public downloads are currently disabled.
      </p>}
    </section>
  );
}
