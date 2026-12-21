import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Store } from '../Store';
import { watchSession, currentSession, requestLogin, clearSession, watchDisplay, rememberDisplay, forgetDisplay } from './saleSession';
import {
  beginDownload, checkOrder, fail, loadCheckout, newRequestId, openCheckout, request, sameFile,
} from './saleClient';
import './SaleCheckout.css';

const money = value => '₹' + value.toLocaleString('en-IN');
const balanceText = units => Math.floor(units / 10).toLocaleString('en-IN') + '.' + (units % 10);
const credits = value => balanceText(value) + ' credits';
const total = item => item.kind === 'wallet' ? credits(item.units) : money(item.rupees);
const dateText = item => new Date(item.createdAt * 1000).toLocaleString('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const labels = {
  phoneAvailable: 'phone', emailAvailable: 'email', websiteAvailable: 'website', addressAvailable: 'address',
};

function describe(item) {
  if (item.kind === 'topup') return 'Add ' + credits(item.units);
  const filters = item.selection.filters;
  const fields = Object.keys(labels).filter(key => filters[key]).map(key => labels[key]);
  return [
    filters.country || 'All countries', filters.product || 'All products',
    fields.length ? 'With ' + fields.join(', ') : '',
    item.count + (item.count === 1 ? ' record' : ' records'), item.format.toUpperCase(),
  ].filter(Boolean).join(' · ');
}

function newest(rows, local) {
  // The order index can lag a confirmed payment or a just-created order.
  // Never downgrade a paid order on a delayed index read.
  const map = new Map(rows.map(row => [row.id, row]));
  local.forEach(row => {
    if (!map.has(row.id) || row.status === 'paid') map.set(row.id, row);
  });
  return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
}

function activeToken() {
  const value = currentSession();
  return value?.expiresAt > Date.now() ? value.token : '';
}

// A new verified login always gets a fresh component, even for the same mobile.
// Login is handled by the website. This panel does not collect a code.
export default function SaleCheckout(props) {
  const [scope, setScope] = useState(() => ({ token: activeToken(), generation: 0 }));
  useEffect(() => watchSession(() => {
    const token = activeToken();
    setScope(old => old.token === token ? old : { token, generation: old.generation + 1 });
  }), []);
  // The header can retain an old account when a second tab signs in.
  // Use only a matching display context. The API validates the separate token.
  const header = useContext(Store)?.state?.userInfo;
  const session = currentSession();
  const matches = session?.expiresAt > Date.now() && header?.isLogin === true &&
    typeof session.customerId === 'string' && session.customerId.length > 0 &&
    typeof session.siteToken === 'string' && session.siteToken.length > 0 &&
    header.userId === session.customerId && header.phone === session.customerId &&
    header.token === session.siteToken && session.token === scope.token;
  const token = matches ? session.token : '';
  const [saved, setSaved] = useState(null);
  useEffect(() => {
    if (token || !header?.isLogin) { setSaved(null); return undefined; }
    return watchDisplay(header, setSaved);
  }, [token, header]);
  return <OrderPanel {...props} saved={saved?.viewer === header ? saved : null} key={scope.generation + (token ? '-on' : '-off')} token={token} />;
}

function OrderPanel({ saved, token, count, selection, rupees, columns, setTradeBusy }) {
  const [format, setFormat] = useState('xlsx');
  const [wallet, setWallet] = useState(null);
  const [items, setItems] = useState([]);
  const [historyReady, setHistoryReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [pack, setPack] = useState('');
  const [review, setReview] = useState(null);
  const [pending, setPending] = useState(null);
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const lifetime = useRef(null);
  const locked = useRef(false);
  const refreshed = useRef(0);
  const reviewBox = useRef(null);

  const busy = Boolean(progress);
  const hasRows = Number.isSafeInteger(count) && count > 0 && count <= 2000 &&
    selection?.tradeType === 'EXPORTS' && rupees === Math.ceil(count * 1723 / 100);
  const balance = wallet?.balanceUnits;
  const short = hasRows && wallet && balance < rupees;
  const paused = wallet?.canBuy === false;
  const websiteOnly = !token && saved?.websiteOnly === true;
  const blocked = websiteOnly || saved?.checking === true || busy || Boolean(review || pending) || Boolean(token && (!wallet || !historyReady || paused));
  const quantity = /^[1-9][0-9]{0,3}$/.test(pack) ? Number(pack) : 0;
  const validPack = quantity >= 1 && quantity <= 1000;
  const searchKey = JSON.stringify([selection, count, format]);
  const previous = hasRows && items.find(item => item.status === 'paid' && sameFile(item, { count, selection, format }));
  const openDirect = target => items.find(item => item.kind === 'direct' &&
    ['ready', 'posting'].includes(item.status) && sameFile(item, target));
  const unfinished = hasRows && openDirect({ count, selection, format });

  // All reads and writes stay tied to one verified session. A delayed response
  // from an old account must not update the new UI or trigger a file download.
  const ensure = useCallback(signal => {
    if (signal.aborted || !token || activeToken() !== token) throw fail('Account changed.');
  }, [token]);

  const call = useCallback(async (signal, route, body) => {
    ensure(signal);
    const data = await request(route, body, token, signal);
    ensure(signal);
    return data;
  }, [ensure, token]);

  const run = useCallback(async (label, work, background = false) => {
    const signal = lifetime.current?.signal;
    if (locked.current || !signal || signal.aborted || !token || activeToken() !== token) return;
    locked.current = true;
    setProgress(label);
    if (!background) {
      setTradeBusy(true);
      setMessage('');
    }
    setProblem('');
    try {
      await work(signal);
    } catch (error) {
      if (!signal.aborted && activeToken() === token) {
        if (error.status === 401) {
          clearSession();
        } else {
          setProblem(error.publicMessage || 'Connection interrupted. Check Recent orders before paying again.');
          setExpanded(true);
        }
      }
    } finally {
      if (!signal.aborted) {
        locked.current = false;
        setProgress('');
        if (!background) setTradeBusy(false);
      }
    }
  }, [token, setTradeBusy]);

  const refresh = useCallback(async (signal, first = false) => {
    const stats = await call(signal, '/wallet/balance');
    if (!Number.isSafeInteger(stats.balanceUnits) || stats.balanceUnits < 0 || typeof stats.canBuy !== 'boolean') {
      setWallet(null);
      throw fail('We could not confirm your balance. Please refresh your account.');
    }
    rememberDisplay(token, stats.balanceUnits);
    setWallet(stats);
    const response = await call(signal, '/trade/history', {});
    if (!Array.isArray(response.items)) throw fail('Unable to check Recent orders. Please refresh your account.');
    const rows = response.items.map(row => checkOrder(row));
    setItems(local => newest(rows, local));
    setHistoryReady(true);
    refreshed.current = Date.now();
    if (first && rows.some(row => row.status !== 'paid')) {
      setExpanded(true);
      setMessage('You have an unfinished order. Check its status below before paying again.');
    }
  }, [call, token]);

  const updateAccount = useCallback((first = false) => {
    if (locked.current) return;
    setHistoryReady(false);
    setWallet(null);
    run('Checking your account…', signal => refresh(signal, first), true);
  }, [refresh, run]);

  useEffect(() => {
    if (!token) return undefined;
    const controller = new AbortController();
    lifetime.current = controller;
    // React Strict Mode can probe mount twice. Only the active mount may fetch.
    Promise.resolve().then(() => { if (!controller.signal.aborted) updateAccount(true); });
    function focus(event) {
      if (!document.hidden && (event.persisted || Date.now() - refreshed.current > 30000)) updateAccount();
    }
    function changed(event) {
      if (event.type !== 'storage' || event.key === 'rbr.in.credits.changed') updateAccount();
    }
    window.addEventListener('storage', changed);
    window.addEventListener('rbr:credits-changed', changed);
    window.addEventListener('pageshow', focus);
    window.addEventListener('online', focus);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      controller.abort();
      locked.current = false;
      setTradeBusy(false);
      window.removeEventListener('storage', changed);
      window.removeEventListener('rbr:credits-changed', changed);
      window.removeEventListener('pageshow', focus);
      window.removeEventListener('online', focus);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [token, setTradeBusy, updateAccount]);

  useEffect(() => {
    setReview(old => old && !old.id && old.kind !== 'topup' && old.searchKey !== searchKey ? null : old);
  }, [searchKey]);

  useEffect(() => {
    if (review) reviewBox.current?.focus();
  }, [review]);

  function remember(item) {
    setItems(old => [item, ...old.filter(row => row.id !== item.id)].slice(0, 100));
  }

  function start(kind) {
    if (blocked || locked.current || (kind !== 'topup' && (!hasRows || unfinished))) return;
    if (!token || activeToken() !== token) {
      requestLogin();
      return;
    }
    setMessage('');
    setProblem('');
    if (kind === 'topup') {
      const needed = short ? Math.ceil((rupees - balance) / 10) : 0;
      setPack(needed > 0 ? String(Math.min(needed, 1000)) : '');
    }
    setReview({ kind, selection, count, rupees, units: rupees, format, searchKey });
  }

  async function file(signal, item) {
    const data = await call(signal, '/trade/file', { id: item.id });
    ensure(signal);
    beginDownload(data.url, item.format);
    setMessage('Your download has started. If you need another copy, use Download again below.');
  }

  async function finish(signal, item) {
    ensure(signal);
    remember(item);
    setPending(null);
    setReview(null);
    setExpanded(true);
    setMessage(item.kind === 'topup' ? 'Credits added to your account.' : 'Payment confirmed. Your file is ready.');
    setHistoryReady(false);
    setWallet(null);
    if (item.kind !== 'direct') {
      // Other tabs must fetch their own amount. Never broadcast customer data.
      try { window.localStorage.setItem('rbr.in.credits.changed', String(Date.now())); } catch { /* Optional. */ }
    }
    // Dispatch file access first. Even a browser download failure must refresh
    // a balance that may already have been debited.
    try {
      if (item.kind !== 'topup') {
        setProgress('Preparing your download…');
        await file(signal, item);
      }
    } finally {
      ensure(signal);
      setProgress('Updating balance…');
      try { await refresh(signal); }
      catch (error) {
        if (error.status === 401) throw error;
        if (!signal.aborted) setProblem('Payment confirmed. Refresh your account to see the latest balance.');
      }
    }
  }

  async function submit(signal, item) {
    ensure(signal);
    setPending(item);
    setReview(null);
    remember(item);
    if (item.status === 'paid') return finish(signal, item);
    if (item.status !== 'ready') throw fail('Your order is processing. Check its status before retrying.');
    const walletPayment = item.kind === 'wallet';
    let body = { id: item.id };
    if (!walletPayment) {
      setProgress('Opening Razorpay…');
      await loadCheckout();
      ensure(signal);
      body = await openCheckout(item, signal);
    }
    setProgress(walletPayment ? 'Confirming credit payment…' : 'Checking payment…');
    if (item.kind !== 'direct') { forgetDisplay(); setWallet(null); }
    let paid = checkOrder(await call(signal, '/trade/confirm', body), item);
    if (paid.status !== 'paid') {
      await new Promise(resolve => setTimeout(resolve, 1200));
      paid = checkOrder(await call(signal, '/trade/recover', { id: item.id }), item);
    }
    if (paid.status !== 'paid') throw fail('Payment is pending. Check this order before trying again.');
    await finish(signal, paid);
  }

  async function place(signal, expected, payload, lookup = false) {
    // A lost response retries the same opaque request, never a new payment.
    setPending({ ...expected, payload });
    setReview(null);
    let raw;
    try {
      raw = await call(signal, '/trade/order', payload);
    } catch (error) {
      if ([400, 403, 409, 413, 422, 429].includes(error.status)) {
        setPending(null);
        setExpanded(true);
        if (error.status === 409) {
          try { await refresh(signal); } catch { /* Keep the original reason. */ }
        }
      }
      throw error;
    }
    let item = checkOrder(raw, expected);
    if (item.status !== 'paid' && (lookup || items.some(old => old.id === item.id))) {
      item = checkOrder(await call(signal, '/trade/recover', { id: item.id }), item);
      remember(item);
      if (item.status !== 'paid') {
        setPending(null);
        setExpanded(true);
        setMessage('Original order found. Check its status and review it below before continuing.');
        return;
      }
    }
    return submit(signal, item);
  }

  const configurable = review?.kind === 'topup' && !review.id;
  const summary = configurable ? { kind: 'topup', rupees: quantity * 10, units: quantity * 10 } : review;
  const notEnough = summary?.kind === 'wallet' && (!wallet || balance < summary.units);
  const conflict = summary?.kind === 'wallet' && openDirect(summary);
  const canConfirm = token && wallet?.canBuy && historyReady && summary && !busy && !notEnough && !conflict &&
    (!unfinished || summary.id || configurable) &&
    (summary.id || (configurable ? validPack : hasRows && summary.searchKey === searchKey));

  function confirm() {
    if (!canConfirm || locked.current) return;
    if (review.id) {
      run('Checking previous order…', async signal => {
        const current = checkOrder(await call(signal, '/trade/recover', { id: review.id }), review);
        await submit(signal, current);
      });
      return;
    }
    run('Checking your order…', async signal => {
      const payload = { kind: review.kind, requestId: newRequestId(),
        ...(configurable ? { credits: quantity } : { selection, count, format }) };
      await place(signal, summary, payload);
    });
  }

  function checkStatus(item, resume = false) {
    run('Checking your order…', async signal => {
      const found = checkOrder(await call(signal, '/trade/recover', { id: item.id }), item);
      remember(found);
      if (found.status === 'paid') return finish(signal, found);
      setPending(null);
      setExpanded(true);
      if (found.status === 'ready' && resume) {
        setReview(found);
        setMessage('Continue only if you have not already paid for this order.');
      } else {
        setMessage(found.status === 'ready' ? 'Payment has not yet been confirmed. Check again if you paid.'
          : 'This order is still processing. Please check again shortly.');
      }
      await refresh(signal);
    });
  }

  return (
    <section className="rbr-trade-card rbr-trade-checkout">
      <div className="rbr-trade-heading">
        <h2>{hasRows ? 'Complete Dataset Details' : 'Your account'}</h2>
        {token && <button type="button" className="rbr-trade-link" onClick={() => updateAccount()}
          disabled={busy}>Refresh balance &amp; orders</button>}
      </div>
      {hasRows && <div className="rbr-trade-details">
        <div><small>Matching records</small><strong>{count.toLocaleString('en-IN')}</strong></div>
        <div><small>Data fields</small>{columns}</div>
        <label><small>File format</small>
          <select aria-label="File format" value={format} onChange={event => setFormat(event.target.value)}
            disabled={busy || Boolean(review || pending)}>
            <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV (.csv)</option>
          </select>
        </label>
      </div>}

      {paused && <p className="rbr-sale-note">New purchases are temporarily unavailable. You can still access paid files in Recent orders.</p>}
      {!paused && hasRows && <div className="rbr-sale-price">
        <small>Total Dataset Price</small>
        <strong className="rbr-trade-price">{money(rupees)}</strong>
      </div>}
      <div className="rbr-trade-purchase">
        {hasRows && !paused && <div>
          {unfinished
            ? <button type="button" className="rbr-trade-primary" disabled={blocked} onClick={() => checkStatus(unfinished, true)}>
                Resume Razorpay order
              </button>
            : <button type="button" className="rbr-trade-primary" disabled={blocked} onClick={() => start('direct')}>Buy &amp; Download</button>}
        </div>}
        <div className="rbr-sale-credits">
          {hasRows && !paused && <button type="button" className="rbr-trade-outline" disabled={blocked || Boolean(short || unfinished)}
            onClick={() => start('wallet')}>Download ({credits(rupees)})</button>}
          <div className="rbr-trade-wallet">
            {token ? <small role="status" aria-atomic="true">Available credits <strong>{wallet ? balanceText(balance)
              : busy ? 'Checking…' : 'Unavailable'}</strong></small>
              : saved?.checking ? <small role="status">Checking account…</small>
              : websiteOnly ? <small role="status">Credits and trade purchases are temporarily unavailable for this account.</small>
              : saved ? <small role="status">Available credits <strong>{balanceText(saved.units)}</strong>
                  {' · Last checked '}{new Date(saved.checkedAt).toLocaleString('en-IN', {
                    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
                  })}</small>
              : <button type="button" className="rbr-trade-link" onClick={() => requestLogin()}>Log in to view credits</button>}
            {!paused && <button type="button" className="rbr-trade-mini" onClick={() => start('topup')}
              disabled={blocked}>+ Purchase Credits</button>}
          </div>
          {!paused && !unfinished && short && <small className="rbr-sale-short">You need {credits(rupees - balance)} more for this file.</small>}
        </div>
      </div>

      {!paused && unfinished && !pending && <p className="rbr-sale-note">
        A Razorpay order for this selection is open. Resume it to check whether payment went through before paying again.
      </p>}
      {previous && <div className="rbr-sale-owned">
        <span>You bought a matching selection on {dateText(previous)}.</span>
        <button type="button" className="rbr-trade-link" disabled={busy}
          onClick={() => run('Preparing your download…', signal => file(signal, previous))}>Download previous file</button>
      </div>}

      {!paused && summary && <div className="rbr-trade-review" ref={reviewBox} tabIndex={-1}>
        <h3>{summary.kind === 'topup' ? 'Purchase credits' : 'Confirm your download'}</h3>
        {configurable && <label>Credits to add (1–1,000)
          <input type="number" min="1" max="1000" step="1" inputMode="numeric" value={pack}
            onChange={event => setPack(event.target.value)} disabled={busy} />
        </label>}
        {configurable && !validPack
          ? <p>Enter a whole number from 1 to 1,000. Each credit costs ₹10.</p>
          : <p>{describe(summary)}</p>}
        {summary.id && <p>Original order from {dateText(summary)} · Ref. {summary.id.slice(-8)}</p>}
        {conflict && <p>Check the pending Razorpay order for this file in Recent orders.</p>}
        {!conflict && notEnough && <p>Insufficient credits. Refresh your account or purchase credits.</p>}
        <div className="rbr-trade-actions">
          <button type="button" className="rbr-trade-link" disabled={busy} onClick={() => { setReview(null); setMessage(''); }}>Cancel</button>
          <button type="button" className="rbr-trade-primary" disabled={!canConfirm} onClick={confirm}>
            {summary.kind === 'wallet' ? 'Spend ' + total(summary)
              : configurable && !validPack ? 'Pay with Razorpay' : 'Pay ' + total(summary) + ' with Razorpay'}
          </button>
        </div>
      </div>}

      <div role="status" aria-live="polite" aria-atomic="true" className="rbr-trade-feedback">
        {progress && <p>{progress}</p>}
        {!progress && message && <p>{message}</p>}
        {!progress && problem && <p className="rbr-trade-error">{problem}</p>}
      </div>

      {pending && !busy && <div className="rbr-trade-review">
        <strong>Check this order before paying again</strong>
        <p>{describe(pending)} · {total(pending)}</p>
        {pending.id ? <button type="button" className="rbr-trade-outline" onClick={() => checkStatus(pending)}>Check payment status</button>
          : <button type="button" className="rbr-trade-outline" onClick={() => run('Finding your order…',
            signal => place(signal, pending, pending.payload, true))}>Find original order</button>}
      </div>}

      {token && <details className="rbr-trade-history" open={expanded}
        onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>Recent orders ({items.length})</summary>
        {items.length === 0 && <p>{historyReady ? 'No recent orders.' : 'Use Refresh balance & orders to check your history.'}</p>}
        {items.map(item => <div key={item.id} className="rbr-trade-order">
          <div>
            <strong>{describe(item)}</strong>
            <small>{total(item)} · {item.status === 'paid' ? item.kind === 'topup' ? 'Credits added' : 'Paid'
              : item.status === 'ready' ? 'Awaiting confirmation' : 'Processing'} · Ref. {item.id.slice(-8)}</small>
            <small>{dateText(item)}</small>
          </div>
          <div className="rbr-trade-actions">
            {item.status === 'paid'
              ? item.kind !== 'topup' && <button type="button" className="rbr-trade-outline" disabled={busy}
                onClick={() => run('Preparing your download…', signal => file(signal, item))}>Download again</button>
              : <>
                <button type="button" className="rbr-trade-link" disabled={busy || Boolean(review || pending)}
                  onClick={() => checkStatus(item)}>Check status</button>
                {item.status === 'ready' && !paused && !(item.kind === 'wallet' && openDirect(item)) && <button type="button" className="rbr-trade-outline" disabled={blocked}
                  onClick={() => checkStatus(item, true)}>Review order</button>}
              </>}
          </div>
        </div>)}
      </details>}
    </section>
  );
}
