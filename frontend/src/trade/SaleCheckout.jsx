import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Store } from '../Store';
import { watchSession, currentSession, requestLogin, clearSession, watchDisplay, rememberDisplay, forgetDisplay,
  renewalStatus, retryRenewal } from './saleSession';
import {
  beginDownload, checkCoverage, checkOrder, creditQuote, orderPaise, fail, loadCheckout, newRequestId, openCheckout, request, sameFile,
} from './saleClient';
import './SaleCheckout.css';

const money = value => '₹' + value.toLocaleString('en-IN');
const balanceText = units => Math.floor(units / 10).toLocaleString('en-IN') + '.' + (units % 10);
const credits = value => balanceText(value) + ' credits';
const tiers = [
  { from: 5001, range: '5,001–10,000' },
  { from: 10001, range: '10,001–50,000' },
  { from: 50001, range: '50,001+' },
].map(tier => ({ ...tier, ...creditQuote(tier.from) }));

const countText = n => n.toLocaleString('en-IN');
const cash = paise => money(Math.floor(paise / 100)) +
  (paise % 100 ? '.' + String(paise % 100).padStart(2, '0') : '');

function offerPrice(pack, enabled) {
  // Accept whole digits or correctly grouped amounts, including 1,00,000.
  const digits = pack.replace(/,/g, '');
  if (!/^[1-9][0-9]{0,12}$/.test(digits)) return null;
  const quantity = Number(digits);
  if (pack !== digits && pack !== countText(quantity) && pack !== quantity.toLocaleString('en-US')) return null;
  return enabled || quantity <= 1000 ? creditQuote(quantity) : null;
}

function coinStack(level) {
  return (
    <svg className="rbr-offer-art" viewBox="0 0 82 62" aria-hidden="true" focusable="false">
      <ellipse fill="currentColor" opacity=".09" cx="41" cy="55" rx="38" ry="6" />
      {[0, 1, 2].slice(0, level).map((i) => {
        const x = 41 + (i - (level - 1) / 2) * 21;
        const n = i + 2;
        return <g key={i} transform={'translate(' + x + ' ' + (i % 2 ? 50 : 52) + ')'}>
          {Array.from({ length: n }, (_, j) =>
            <g key={j} transform={'translate(0 ' + -j * 8 + ')'}>
              <path fill="currentColor" d="M-15 -8h30v8c0 7-30 7-30 0z" stroke="currentColor" strokeWidth="1.5" />
              <path d="M-10 -5v8m4-6v7" stroke="white" opacity=".4" strokeWidth="2" />
              <ellipse cx="0" cy="-8" rx="15" ry="5.5" fill="white" stroke="currentColor" strokeWidth="1.6" />
              <ellipse cx="0" cy="-8" rx="10" ry="3" fill="currentColor" opacity=".24" />
            </g>)}
        </g>;
      })}
      <path d="M22 4Q22 13 30 13Q22 13 22 22Q22 13 14 13Q22 13 22 4" fill="currentColor" />
      <path d="M37 0q0 6 5 6q-5 0-5 6q0-6-5-6q5 0 5-6" fill="currentColor" opacity=".55" />
    </svg>
  );
}

function quickPacks(needed, enabled) {
  // The first card fills this customer's shortfall. A matching preset appears only once.
  const presets = enabled ? [100, 500, 5001] : [100, 500];
  const includeFile = Number.isSafeInteger(needed) && needed > 0 &&
    (enabled || needed <= 1000) && Boolean(creditQuote(needed));
  const quantities = includeFile ? [needed, ...presets.filter(n => n !== needed)] : presets;
  return quantities.map(creditQuote);
}

const creditTerms = 'Credit purchases are non-refundable, except where required by law.';
const fileTerms = 'Once delivered, digital downloads are non-refundable, except where required by law.';

function creditChoices({ pack, setPack, quote, enabled, busy, needed = 0, ratesOpen = false, setRatesOpen }) {
  const packs = quickPacks(needed, enabled);
  const next = enabled && quote && tiers.find(t => t.from > quote.credits);
  const difference = next ? next.amountPaise - quote.amountPaise : 0;
  const extra = next ? next.from - quote.credits : 0;
  // Suggest an upgrade only if it costs less, costs the same or is within 5% of the entered total.
  const nearOffer = next && difference <= Math.floor(quote.amountPaise / 20);
  return (
    <div className="rbr-offers">
      <p className="rbr-offer-intro">{enabled
        ? 'Choose a pack or enter a quantity. The discount applies to every credit in your purchase.'
        : 'Choose a pack or enter a quantity. Each credit costs ₹10.'}</p>
      <div className="rbr-quick-packs" role="group" aria-label="Credit packs">
        {packs.map(q => {
          const selected = quote?.credits === q.credits;
          const forFile = q.credits === needed;
          const quantity = countText(q.credits) + (q.credits === 1 ? ' credit' : ' credits');
          return <button key={q.credits} type="button" disabled={busy}
            className={'rbr-quick-pack' + (q.discount ? ' rbr-quick-deal' : '')}
            aria-current={selected ? 'true' : undefined}
            aria-label={quantity + ' for ' + cash(q.amountPaise) + (forFile ? ', for this file' : '') +
              (q.discount ? ', ' + q.discount + '% off, save ' + cash(q.savingsPaise) : '')}
            onClick={() => setPack(String(q.credits))}>
            <span className="rbr-quick-title"><strong>{quantity}</strong>
              {q.discount > 0 && <span className="rbr-quick-badge">{q.discount}% off</span>}
            </span>
            <span className="rbr-quick-price">{cash(q.amountPaise)}</span>
            {forFile && <span className="rbr-quick-file">For this file</span>}
            {q.discount > 0 && <span className="rbr-quick-saving">Save {cash(q.savingsPaise)}</span>}
          </button>;
        })}
      </div>
      {enabled && <details className="rbr-offer-rates" open={ratesOpen || undefined}
        onToggle={event => setRatesOpen?.(event.currentTarget.open)}>
        <summary>See bulk rates · Save up to 25%</summary>
        <div className="rbr-offer-grid" role="group" aria-label="Bulk discounts">
          {tiers.map((t, i) => {
            const selected = quote?.discount === t.discount;
            const unit = cash(1000 - 10 * t.discount);
            return <button type="button" key={t.from}
              className={'rbr-offer-tier rbr-tier-' + i} aria-pressed={selected}
              aria-label={selected
                ? t.discount + '% discount applied to ' + countText(quote.credits) + ' credits'
                : 'Choose ' + countText(t.from) + ' credits at ' + unit + ' each, ' + t.discount + '% off'}
              onClick={() => { if (!selected) setPack(String(t.from)); }} disabled={busy}>
              <span className="rbr-offer-banner">
                <span className="rbr-offer-discount">{t.discount}% off</span>
                {i === 2 && <span className="rbr-offer-best">Best value</span>}
                <span className="rbr-offer-tick" aria-hidden="true">{selected ? '✓' : ''}</span>
              </span>
              <strong>{t.range} credits</strong>
              <span className="rbr-offer-rate">{unit} per credit</span>
              {coinStack(i + 1)}
              <span className="rbr-offer-benefit">Save {cash(t.savingsPaise)} or more</span>
            </button>;
          })}
        </div>
      </details>}
      <div className="rbr-offer-body">
        <div className="rbr-offer-edit">
          <label htmlFor="rbr-sale-quantity">Credits to add</label>
          <input type="text" inputMode="numeric" id="rbr-sale-quantity" autoComplete="off"
            value={pack} placeholder="Enter quantity" aria-invalid={Boolean(pack && !quote)}
            disabled={busy} onChange={event => setPack(event.target.value.trim())} />
          {pack && !quote && <span className="rbr-trade-error" role="alert">{enabled
            ? 'Enter a whole number of credits, such as 3,000 or 5,001.'
            : 'Enter a whole number from 1 to 1,000.'}</span>}
          {nearOffer && <div className="rbr-offer-next" role="status">
            <span>{difference < 0
              ? 'Get ' + countText(extra) + ' more ' + (extra === 1 ? 'credit' : 'credits') + ' and pay ' + cash(-difference) + ' less.'
              : difference === 0 ? 'Get ' + countText(extra) + ' more credits for the same total.'
              : 'Add ' + countText(extra) + (extra === 1 ? ' credit' : ' credits') + ' for ' + next.discount + '% off the whole purchase.'}</span>
            <button type="button" disabled={busy} className="rbr-trade-link" onClick={() => setPack(String(next.from))}>
              Choose {countText(next.from)} for {cash(next.amountPaise)} <span aria-hidden="true">→</span>
            </button>
          </div>}
        </div>
        <div role="status" aria-live="polite" aria-atomic="true" className="rbr-offer-bill">
          {quote ? <>
            <div><span>{countText(quote.credits)} {quote.credits === 1 ? 'credit' : 'credits'} × ₹10</span>
              <span>{cash(quote.listPaise)}</span></div>
            {quote.discount > 0 && <div className="rbr-offer-saved">
              <span>You save {quote.discount}%</span><strong>−{cash(quote.savingsPaise)}</strong>
            </div>}
            <div className="rbr-offer-total"><span>You pay</span><strong>{cash(quote.amountPaise)}</strong></div>
            <span className="rbr-gst-line">GST included</span>
          </> : <span>Enter a quantity to see your total. GST included.</span>}
        </div>
      </div>
      <small className="rbr-refund-note" id="rbr-purchase-terms">{creditTerms}</small>
    </div>
  );
}

const total = item => item.kind === 'wallet' ? credits(item.units) : cash(orderPaise(item));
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
    countText(item.count) + (item.scope === 'new' ? ' new' : '') + (item.count === 1 ? ' record' : ' records'), item.format.toUpperCase(),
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
  const [scope, setScope] = useState(() => ({ token: activeToken(), renewal: renewalStatus(), generation: 0 }));
  useEffect(() => watchSession(() => {
    const token = activeToken();
    const renewal = renewalStatus();
    setScope(old => old.token === token && old.renewal === renewal ? old :
      { token, renewal, generation: old.generation + (old.token === token ? 0 : 1) });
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
  return <OrderPanel {...props} renewal={scope.renewal} remembered={header?.isLogin === true} saved={saved?.viewer === header ? saved : null}
    key={scope.generation + (token ? '-on' : '-off')} token={token} />;
}

function OrderPanel({ saved, renewal, remembered, token, count: matched, selection, rupees: fullPrice, columns, setTradeBusy }) {
  const [snapshot, setSnapshot] = useState(null);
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
  const hasMatches = Number.isSafeInteger(matched) && matched > 0 && matched <= 2000 &&
    selection?.tradeType === 'EXPORTS' && fullPrice === Math.ceil(matched * 1723 / 100);
  // The account and the filters must both still match when a response arrives.
  const selectionKey = JSON.stringify([selection, matched]);
  const incremental = Boolean(token && wallet?.newRecords === true && hasMatches && wallet.canBuy);
  const checked = incremental && snapshot?.wallet === wallet && snapshot.key === selectionKey ? snapshot : null;
  const coverage = checked?.coverage;
  const count = incremental ? coverage?.newCount || 0 : matched;
  const rupees = incremental ? Math.ceil(count * 1723 / 100) : fullPrice;
  const hasRows = hasMatches && count > 0 && (!token || Boolean(wallet && historyReady));
  const newOnly = coverage ? { scope: 'new', quoteId: coverage.quoteId } : {};
  const returning = coverage && coverage.owned > 0;
  const balance = wallet?.balanceUnits;
  const short = hasRows && wallet && balance < rupees;
  const paused = wallet?.canBuy === false;
  const websiteOnly = !token && saved?.websiteOnly === true;
  // The remembered profile can show a dated balance. It cannot tell us
  // whether any of the selected records have already been purchased.
  const checkAccount = remembered && !token && !websiteOnly;
  const blocked = checkAccount || websiteOnly || saved?.checking === true || busy || Boolean(review || pending) || Boolean(token && (!wallet || !historyReady || paused));
  const bulk = wallet?.bulkCredits === true;
  const quote = offerPrice(pack, bulk);
  const validPack = quote !== null;
  const searchKey = JSON.stringify([selectionKey, count, format, coverage?.quoteId]);
  // A historical file can contain only part of today's matches. Label it by
  // date and size. It is a free copy, never proof of which rows to sell.
  const previous = hasMatches && items.find(item => item.status === 'paid' && item.kind !== 'topup' &&
    sameFile(item, { ...item, selection, format, count: incremental ? item.count : matched }));
  const needed = short && (incremental || !previous) ? Math.ceil((rupees - balance) / 10) : 0;
  const openDirect = target => items.find(item => item.kind === 'direct' &&
    ['ready', 'posting'].includes(item.status) && sameFile(item, target));
  const unfinished = hasRows && openDirect({ count, selection, format, ...newOnly });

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

  useEffect(() => {
    setSnapshot(null);
    if (!incremental || !historyReady) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const [filters, size] = JSON.parse(selectionKey);
    Promise.resolve().then(async () => {
      if (signal.aborted) return;
      try {
        const data = await call(signal, '/trade/history', { selection: filters });
        const verified = checkCoverage(data, size);
        if (!signal.aborted) setSnapshot({ key: selectionKey, wallet, coverage: verified });
      } catch (error) {
        if (signal.aborted || activeToken() !== token) return;
        if (error.status === 401) { clearSession(); return; }
        setSnapshot({ key: selectionKey, wallet,
          error: error.publicMessage || 'We could not check your purchases. Refresh your balance and orders to try again.' });
        setExpanded(true);
      }
    });
    return () => controller.abort();
  }, [call, selectionKey, incremental, historyReady, wallet, token]);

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
    if (!Number.isSafeInteger(stats.balanceUnits) || stats.balanceUnits < 0 || typeof stats.canBuy !== 'boolean' ||
        (stats.newRecords !== undefined && typeof stats.newRecords !== 'boolean')) {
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

  function start(kind, ratesOpen = false) {
    if (blocked || locked.current || (kind !== 'topup' && (!hasRows || unfinished))) return;
    if (!token || activeToken() !== token) {
      // An expiry between rendering and a click must never open a duplicate
      // login or repeat a payment. The next panel loads a fresh quote.
      if (renewalStatus()) retryRenewal();
      else if (!token) requestLogin();
      return;
    }
    setMessage('');
    setProblem('');
    if (kind === 'topup') {
      setPack(needed && (bulk || needed <= 1000) ? String(needed) : '');
    }
    setReview({ kind, selection, count, rupees, units: rupees, format, searchKey,
      ...(kind === 'topup' ? { ratesOpen } : newOnly) });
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
    // Other tabs must fetch their own balance and ownership. Broadcast no account details.
    try { window.localStorage.setItem('rbr.in.credits.changed', String(Date.now())); } catch { /* Optional. */ }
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
  const summary = configurable ? { kind: 'topup', ...quote } : review;
  const projected = configurable && quote && wallet && Number.isSafeInteger(balance + quote.units)
    ? balance + quote.units : null;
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
        ...(configurable ? { credits: quote.credits } : { selection, count, format, ...newOnly }) };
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
        <h2>{hasMatches ? 'Complete Dataset Details' : 'Your account'}</h2>
        {token && <button type="button" className="rbr-trade-link" onClick={() => updateAccount()}
          disabled={busy}>Refresh balance &amp; orders</button>}
      </div>
      {hasMatches && <div className="rbr-trade-details">
        <div><small>Matching records</small><strong>{countText(matched)}</strong></div>
        <div><small>Data fields</small>{columns}</div>
        <label><small>File format</small>
          <select aria-label="File format" value={format} onChange={event => setFormat(event.target.value)}
            disabled={busy || Boolean(review || pending)}>
            <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV (.csv)</option>
          </select>
        </label>
      </div>}

      {paused && <p className="rbr-sale-note">New purchases are temporarily unavailable. You can still access paid files in Recent orders.</p>}
      {incremental && historyReady && !checked && <p className="rbr-sale-note" role="status">Checking which records you already own…</p>}
      {checked?.error && <p className="rbr-trade-error" role="alert">{checked.error}</p>}
      {returning && <div className="rbr-ownership" role="status">
        <div>
          <strong>{count ? countText(count) + (count === 1 ? ' new record' : ' new records') + ' to download'
            : 'You already own all matching records'}</strong>
          <span>{count ? countText(coverage.owned) + ' already purchased. Only the new records are included in this file.'
            : 'Your original files are available free in Recent orders.'}</span>
        </div>
        {coverage.changed > 0 && <p>{countText(coverage.changed)} {coverage.changed === 1
          ? 'previously purchased record has' : 'previously purchased records have'} changed.
          {coverage.addedDetails > 0 && (' ' + countText(coverage.addedDetails) +
            (coverage.addedDetails === 1 ? ' has' : ' have') + ' new contact details.')}
          {' '}Updates are excluded from this file and price.</p>}
      </div>}
      {checkAccount && renewal && <div className="rbr-ownership">
        <div role="status">
          {renewal === 'idle' ? <strong>Balance and previous orders</strong> :
            renewal === 'checking' ? <strong>Checking your balance and previous orders…</strong> : <>
            <strong>We couldn’t refresh your balance and orders.</strong>
            <span>Check your connection and try again. You can also sign in again.</span>
          </>}
        </div>
        {renewal === 'idle' && <button type="button" className="rbr-trade-outline"
          onClick={() => retryRenewal()}>Refresh balance &amp; orders</button>}
        {renewal === 'retry' && <>
          <button type="button" className="rbr-trade-outline" onClick={() => retryRenewal()}>Try again</button>
          <button type="button" className="rbr-trade-link" onClick={() => requestLogin()}>Sign in again</button>
        </>}
      </div>}
      {checkAccount && !renewal && <div className="rbr-ownership">
        <div role="status">
          {saved?.checking ? <strong>Checking your account…</strong> : <>
            {saved ? <strong>Available credits {balanceText(saved.units)} · Last checked {new Date(saved.checkedAt)
              .toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</strong>
              : <strong>Balance and previous orders</strong>}
            <span>{hasMatches ? 'Confirm your account to see which records you own and the price for any new ones.'
              : 'Confirm your account to see your current balance and previous downloads.'}</span>
          </>}
        </div>
        {!saved?.checking && <button type="button" className="rbr-trade-outline"
          onClick={() => requestLogin()}>Check balance &amp; orders</button>}
      </div>}
      {!checkAccount && !paused && hasRows && <div className="rbr-sale-price">
        <small>{returning ? 'Price for new records only' : 'Total Dataset Price'}</small>
        <div className="rbr-total-with-tax">
          <strong className="rbr-trade-price">{money(rupees)}</strong>
          <span className="rbr-gst-line">GST included</span>
        </div>
        {!token && !websiteOnly && !saved && <small>Sign in to exclude records you already own.</small>}
      </div>}
      {!checkAccount && <div className="rbr-trade-purchase">
        {hasRows && !paused && <div>
          {unfinished
            ? <button type="button" className="rbr-trade-primary" disabled={blocked} onClick={() => checkStatus(unfinished, true)}>
                Resume Razorpay order
              </button>
            : <button type="button" className="rbr-trade-primary" disabled={blocked} onClick={() => start('direct')}>
                {returning ? 'Buy & Download ' + countText(count) + (count === 1 ? ' new record' : ' new records') : 'Buy & Download'}
              </button>}
        </div>}
        <div className="rbr-sale-credits">
          {hasRows && !paused && <button type="button" className="rbr-trade-outline" disabled={blocked || Boolean(short || unfinished)}
            onClick={() => start('wallet')}>Download ({credits(rupees)})</button>}
          <div className="rbr-trade-wallet">
            {token ? <small role="status" aria-atomic="true">Available credits <strong>{wallet ? balanceText(balance)
              : busy ? 'Checking…' : 'Unavailable'}</strong></small>
              : websiteOnly ? <small role="status">Credits and trade purchases are temporarily unavailable for this account.</small>
              : <button type="button" className="rbr-trade-link" onClick={() => requestLogin()}>Log in to view credits</button>}
            {!paused && <button type="button" className="rbr-trade-mini" onClick={() => start('topup')}
              disabled={blocked}>+ Purchase Credits</button>}
          </div>
          {bulk && !paused && !review && !pending &&
            <button type="button" className="rbr-offer-teaser" disabled={blocked} onClick={() => start('topup', true)}>
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
                <path d="M2 3a1 1 0 0 1 1-1h7l8 8-8 8-8-8Z" fill="none" stroke="currentColor" strokeWidth="1.6"/>
                <circle cx="6.5" cy="6.5" r="1.5" fill="currentColor"/>
              </svg>
              Save up to 25% on bulk credits <span aria-hidden="true">→</span>
            </button>}
          {!paused && !unfinished && (incremental || !previous) && short && <small className="rbr-sale-short">You need {credits(rupees - balance)} more for this file.</small>}
        </div>
      </div>}

      {!paused && unfinished && !pending && <p className="rbr-sale-note">
        A Razorpay order for this selection is open. Resume it to check whether payment went through before paying again.
      </p>}
      {previous && <div className="rbr-sale-owned">
        <span>{incremental
          ? 'Previous file for these filters · ' + countText(previous.count) + (previous.count === 1 ? ' record' : ' records') +
            ' · ' + dateText(previous) + '. Download this original file for free.'
          : 'You bought a matching selection on ' + dateText(previous) + '. Download that file again for free.'}</span>
        <button type="button" className="rbr-trade-link" disabled={busy}
          onClick={() => run('Preparing your download…', signal => file(signal, previous))}>Download previous file</button>
      </div>}

      {!paused && summary && <div className="rbr-trade-review" ref={reviewBox} tabIndex={-1}>
        <h3>{summary.kind === 'topup' ? 'Purchase credits' : 'Confirm your download'}</h3>
        {configurable
          ? creditChoices({ pack, setPack, quote, enabled: bulk, busy, needed, ratesOpen: review.ratesOpen })
          : <>
              <p>{describe(summary)}</p>
              <div className="rbr-total-with-tax">
                <strong>{summary.kind === 'wallet' ? 'You spend ' : 'You pay '}{total(summary)}</strong>
                <span className="rbr-gst-line">GST included</span>
              </div>
              <small className="rbr-refund-note" id="rbr-purchase-terms">
                {summary.kind === 'topup' ? creditTerms : fileTerms}
              </small>
            </>}
        {configurable && <p className="rbr-projection">Adding credits and buying a file are separate steps.</p>}
        {projected !== null && <p className="rbr-projection">
          After top-up · {credits(projected)}
          {hasRows && !unfinished && (incremental || !previous) && (projected >= rupees
            ? ' · After downloading this file · ' + credits(projected - rupees)
            : ' · Still needed for this file · ' + credits(rupees - projected))}
        </p>}
        {summary.id && <p>Original order from {dateText(summary)} · Ref. {summary.id.slice(-8)}</p>}
        {conflict && <p>Check the pending Razorpay order for this file in Recent orders.</p>}
        {!conflict && notEnough && <p>Insufficient credits. Refresh your account or purchase credits.</p>}
        <div className={'rbr-trade-actions' + (configurable ? ' rbr-offer-actions' : '')}>
          <button type="button" className="rbr-trade-link" disabled={busy} onClick={() => { setReview(null); setMessage(''); }}>Cancel</button>
          <button type="button" className="rbr-trade-primary" aria-describedby="rbr-purchase-terms" disabled={!canConfirm} onClick={confirm}>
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
