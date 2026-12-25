import React, { useCallback, useEffect, useRef, useState } from 'react';
import SaleCheckout from '../trade/SaleCheckout';
import './ImportExportIndia.css';

const PUBLIC_SEARCH = 'https://qdm58guffc.execute-api.ap-south-1.amazonaws.com/search';
const COUNTRIES = ['Malaysia', 'Thailand', 'UAE', 'United Kingdom', 'United States'];
const PRODUCTS = [
  'Agricultural Inputs and Food Products', 'Basmati Rice', 'Cumin',
  'Fashion Jewellery', 'Fresh Fruits & Vegetables', 'Gems and Jewellery',
  'Gold and Diamond Jewellery', 'Indian Turmeric and Spice Products',
  'Precious Jewellery', 'Raw and Unwrought Aluminum', 'Readymade Garments',
];
const AVAILABILITY = [
  ['phoneAvailable', 'Phone number available'],
  ['emailAvailable', 'Email address available'],
  ['websiteAvailable', 'Website available'],
  ['addressAvailable', 'Address available'],
];
const FIELDS = [
  'Company Name', 'Company Type', 'Product', 'Country', 'City', 'Address',
  'Phone Number', 'Email Address', 'Website', 'Contact Person', 'Designation',
  'Brands', 'Company Briefing', 'Imports from India', 'Supply Requested',
  'Verification Status', 'Information Source', 'Last Updated',
];
const INITIAL = {
  tradeType: 'EXPORTS', product: '', country: '',
  phoneAvailable: false, emailAvailable: false,
  websiteAvailable: false, addressAvailable: false,
};

export function quote(count) {
  if (!Number.isSafeInteger(count) || count < 0 || count > 2000) {
    throw new Error('Unexpected record count');
  }
  const rupees = Math.floor((count * 1723 + 99) / 100);
  return { rupees, credits: rupees / 10 };
}
const fmt = n => n.toLocaleString('en-IN');

export function buildRequest(selection) {
  if (!selection || !['IMPORTS', 'EXPORTS'].includes(selection.tradeType) ||
      (selection.country !== '' && !COUNTRIES.includes(selection.country)) ||
      (selection.product !== '' && !PRODUCTS.includes(selection.product))) {
    throw new Error('Invalid search options');
  }
  const filters = {};
  if (selection.country) filters.country = selection.country;
  if (selection.product) filters.product = selection.product;
  AVAILABILITY.forEach(([key]) => {
    if (selection[key] !== undefined && typeof selection[key] !== 'boolean') throw new Error('Invalid filter');
    if (selection[key]) filters[key] = true;
  });
  return { tradeType: selection.tradeType, filters };
}

export function validateResponse(response, request) {
  if (!response || typeof response !== 'object' ||
      Object.keys(response).sort().join(',') !== 'preview,totalRecords') {
    throw new Error('Unexpected search response');
  }
  const count = response.totalRecords;
  quote(count);
  if (!Array.isArray(response.preview) || response.preview.length !== Math.min(count, 8) ||
      (request.tradeType === 'IMPORTS' && count !== 0)) {
    throw new Error('Unexpected preview count');
  }
  const flags = AVAILABILITY.map(([key]) => key);
  const fields = ['companyName', 'companyType', 'country', 'product', ...flags].sort().join(',');
  const preview = response.preview.map(row => {
    if (!row || Object.keys(row).sort().join(',') !== fields ||
        row.companyName !== 'Hidden until purchase' || row.companyType !== 'Importer' ||
        !COUNTRIES.includes(row.country) || !PRODUCTS.includes(row.product) ||
        flags.some(key => typeof row[key] !== 'boolean') ||
        (request.filters.country && row.country !== request.filters.country) ||
        (request.filters.product && row.product !== request.filters.product) ||
        flags.some(key => request.filters[key] && !row[key])) {
      throw new Error('Unexpected preview data');
    }
    return {
      companyName: row.companyName, companyType: row.companyType,
      country: row.country, product: row.product,
      phoneAvailable: row.phoneAvailable, emailAvailable: row.emailAvailable,
      websiteAvailable: row.websiteAvailable, addressAvailable: row.addressAvailable,
    };
  });
  return { totalCount: count, preview };
}

export async function liveSearch(selection, signal) {
  const request = buildRequest(selection);
  const response = await fetch(PUBLIC_SEARCH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) {
    const message = response.status === 429
      ? 'Too many requests. Please wait a moment.'
      : 'Live search is temporarily unavailable.';
    const error = new Error(message);
    error.publicMessage = message;
    throw error;
  }
  return validateResponse(await response.json(), request);
}

function Availability({ available }) {
  return <span className={available ? 'rbr-trade-available' : 'rbr-trade-unavailable'}>
    {available ? 'Available' : 'Not available'}
  </span>;
}

const PAGE_PATH = '/imports-exports-india';
const CANONICAL = 'https://www.rajanbusinessreports.in' + PAGE_PATH;

// A shared URL may select public filters only. Unknown query parameters never
// enter the request, the links we issue, the preview or the estimate.
export function readFilters(search) {
  const params = new URLSearchParams(search);
  const selection = { ...INITIAL };
  for (const key of Object.keys(INITIAL)) {
    if (!params.has(key)) continue;
    const values = params.getAll(key);
    if (values.length !== 1) return null;
    const value = values[0];
    if (typeof INITIAL[key] === 'boolean') {
      if (!['1', '0', 'true', 'false'].includes(value)) return null;
      selection[key] = value === '1' || value === 'true';
    } else {
      selection[key] = value;
    }
  }
  try { buildRequest(selection); return selection; }
  catch { return null; }
}

export function filterQuery(selection) {
  const { tradeType, filters } = buildRequest(selection);
  const query = new URLSearchParams();
  if (tradeType !== INITIAL.tradeType) query.set('tradeType', tradeType);
  Object.entries(filters).forEach(([key, value]) => query.set(key, value === true ? '1' : value));
  return query.toString();
}

export function publicLink(selection) {
  const path = CANONICAL;
  const params = filterQuery(selection);
  return params ? path + '?' + params : path;
}

function syncAddress(selection) {
  // Keep campaign attribution in this tab. Public links exclude it.
  try {
    const here = new URL(window.location.href);
    if (here.pathname.replace(/\/$/, '') !== PAGE_PATH) return;
    const params = new URLSearchParams(filterQuery(selection));
    here.searchParams.forEach((value, key) => {
      if (/^(utm_[a-z_]+|gclid|fbclid|msclkid|gbraid|wbraid)$/i.test(key)) {
        params.append(key, value);
      }
    });
    here.search = params.toString();
    if (here.href !== window.location.href) {
      window.history.replaceState(window.history.state, '', here.href);
    }
  } catch { /* A restricted browser can still display the search results. */ }
}

function pageMetadata() {
  const title = document.title;
  const heading = 'India Import & Export Database | Rajan Business Reports';
  document.title = heading;
  const restore = [];
  function configure(tag, type, key, attr, value) {
    const existing = document.head.querySelector(tag + '[' + type + '="' + key + '"]');
    const node = existing || document.createElement(tag);
    const oldValue = node.getAttribute(attr);
    node.setAttribute(type, key);
    node.setAttribute(attr, value);
    if (!existing) document.head.appendChild(node);
    restore.push(() => {
      if (node.getAttribute(attr) !== value) return;
      if (!existing) node.remove();
      else if (oldValue === null) node.removeAttribute(attr);
      else node.setAttribute(attr, oldValue);
    });
  }
  configure('meta', 'name', 'description', 'content',
    'Search overseas importers by product, country and available contact details. Preview matching records and buy your selection in Excel or CSV.');
  configure('link', 'rel', 'canonical', 'href', CANONICAL);
  return () => {
    if (document.title === heading) document.title = title;
    restore.forEach(reset => reset());
  };
}

function ColumnsInfo() {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const trigger = useRef(null);
  const box = useRef(null);
  const returning = useRef(false);

  function show() {
    if (returning.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    setAbove(window.innerHeight - anchor.bottom < 360 && anchor.top > window.innerHeight / 2);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    returning.current = true;
    trigger.current.focus({ preventScroll: true });
    returning.current = false;
  }

  useEffect(() => {
    if (!open) return undefined;
    function outside(event) {
      if (!box.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key !== 'Escape') return;
      if (box.current?.contains(document.activeElement)) close();
      else setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={box} className="rbr-trade-tooltip"
      onMouseEnter={show}
      onMouseLeave={() => {
        if (!box.current.contains(document.activeElement)) setOpen(false);
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}>
      <button ref={trigger} type="button" className="rbr-trade-field-button"
        aria-expanded={open} aria-controls={open ? 'rbr-india-column-list' : undefined}
        onFocus={show} onClick={show}>
        {FIELDS.length} columns <span aria-hidden="true">ⓘ</span>
      </button>
      {open && <div className={'rbr-trade-pop' + (above ? ' rbr-trade-pop-above' : '')} id="rbr-india-column-list">
        <div className="rbr-trade-heading">
          <b>Full dataset fields</b>
          <button type="button" className="rbr-trade-link" onClick={close}>Close</button>
        </div>
        <ol>{FIELDS.map(field => <li key={field}>{field}</li>)}</ol>
        <small>Some fields may be blank. Use the contact filters to require specific details.</small>
      </div>}
    </div>
  );
}

function ShareSearch({ url }) {
  const [status, setStatus] = useState('idle');
  useEffect(() => {
    if (status !== 'copied') return undefined;
    const timer = setTimeout(() => setStatus('idle'), 3000);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus('copied');
    } catch { setStatus('manual'); }
  }
  return (
    <div className="rbr-trade-share">
      <button type="button" className="rbr-trade-link" onClick={copy}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M10 13a5 5 0 0 0 7 .1l3.5-3.5a5 5 0 0 0-7.1-7L11.5 4.5M14 11a5 5 0 0 0-7-.1l-3.5 3.5a5 5 0 0 0 7.1 7l1.9-1.9"/>
        </svg>
        <span aria-live="polite">{status === 'copied' ? 'Link copied' : 'Copy search link'}</span>
      </button>
      {status === 'manual' && <label>
        Select and copy this link
        <input type="text" readOnly value={url} onFocus={event => event.currentTarget.select()} />
      </label>}
    </div>
  );
}

const records = value => fmt(value) + (value === 1 ? ' matching record' : ' matching records');
const FILTER_DELAY_MS = 350;
const MIN_SEARCH_INTERVAL_MS = 500;

export default function ImportExportIndia() {
  const [tradeBusy, setTradeBusy] = useState(false);
  const [selection, setSelection] = useState(INITIAL);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(null);
  const preview = useRef(null);
  const [loadingHeight, setLoadingHeight] = useState(160);
  const currentFilters = useRef(INITIAL);
  const scheduled = useRef(null);
  const nextAllowed = useRef(0);
  const active = useRef(null);
  const address = useRef(null);
  const revision = useRef(0);

  const cancel = useCallback(() => {
    revision.current += 1;
    clearTimeout(scheduled.current);
    scheduled.current = null;
    if (active.current) {
      clearTimeout(active.current.timeout);
      active.current.controller.abort();
      active.current = null;
    }
  }, []);

  const run = useCallback((next, delay = 0) => {
    // Clear the previous quote immediately, even when the request will wait.
    cancel();
    const id = revision.current;
    currentFilters.current = next;
    // Keep the filter controls steady when the old preview disappears.
    if (preview.current) setLoadingHeight(Math.min(preview.current.offsetHeight, 560));
    setSelection(next);
    setBusy(true);
    setResult(null);
    setError(null);
    syncAddress(next);
    address.current = window.location.search;

    async function search() {
      if (revision.current !== id) return;
      scheduled.current = null;
      nextAllowed.current = performance.now() + MIN_SEARCH_INTERVAL_MS;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      active.current = { controller, timeout };
      try {
        const data = await liveSearch(next, controller.signal);
        if (revision.current === id) setResult(data);
      } catch (err) {
        if (revision.current === id) {
          const message = err.name === 'AbortError'
            ? 'Search timed out.'
            : err.publicMessage || 'Unable to load the results.';
          setError({ message, retryable: true });
        }
      } finally {
        clearTimeout(timeout);
        if (revision.current === id) {
          active.current = null;
          setBusy(false);
        }
      }
    }

    // Combine quick edits and space out requests from this tab.
    const wait = Math.max(delay, Math.ceil(nextAllowed.current - performance.now()));
    if (wait > 0) scheduled.current = setTimeout(search, wait);
    else search();
  }, [cancel]);

  useEffect(() => pageMetadata(), []);
  useEffect(() => {
    let mounted = true;
    function restore() {
      address.current = window.location.search;
      const initial = readFilters(address.current);
      if (!initial) {
        cancel();
        currentFilters.current = INITIAL;
        setSelection(INITIAL);
        setResult(null);
        setBusy(false);
        setError({ message: 'This link includes an unavailable filter. Choose another filter or use Clear filters.' });
        return;
      }
      run(initial);
    }
    // Avoid a second request on a development Strict Mode trial mount.
    Promise.resolve().then(() => { if (mounted) restore(); });
    function onHistory() {
      if (window.location.pathname.replace(/\/$/, '') === PAGE_PATH &&
          address.current !== window.location.search) restore();
    }
    window.addEventListener('popstate', onHistory);
    return () => {
      mounted = false;
      window.removeEventListener('popstate', onHistory);
      cancel();
    };
  }, [run, cancel]);

  function apply(next, delay = 0) {
    if (!tradeBusy) run(next, delay);
  }

  function change(key, value) {
    apply({ ...currentFilters.current, [key]: value }, FILTER_DELAY_MS);
  }

  function clear() {
    apply({ ...INITIAL, tradeType: currentFilters.current.tradeType });
  }

  const count = result ? result.totalCount : null;
  const { rupees } = quote(count ?? 0);
  const isExport = selection.tradeType === 'EXPORTS';
  const shareUrl = result ? publicLink(selection) : '';

  return (
    <main className="rbr-trade">
      <section className="rbr-trade-hero" aria-labelledby="rbr-india-title">
        <h1 id="rbr-india-title">India Import &amp; Export Database</h1>
        <p>{isExport
          ? 'Find overseas importers by product, country and available contact details.'
          : 'Search for suppliers in overseas markets by product and country.'}</p>
      </section>

      <section className="rbr-trade-card" aria-label="Search filters">
        <div className="rbr-trade-tabs" role="group" aria-label="Trade direction">
          {['EXPORTS', 'IMPORTS'].map(trade => (
            <button key={trade} type="button" aria-pressed={selection.tradeType === trade}
              disabled={tradeBusy} onClick={() => {
                if (trade !== currentFilters.current.tradeType) apply({ ...currentFilters.current, tradeType: trade });
              }}>
              {trade === 'EXPORTS' ? 'Exports' : 'Imports'}
            </button>
          ))}
        </div>
        <div>
          <div className="rbr-trade-filters rbr-trade-company-filters">
            <label>Product
              <select disabled={tradeBusy} value={selection.product} onChange={event => change('product', event.target.value)}>
                <option value="">All products</option>
                {PRODUCTS.map(product => <option key={product} value={product}>{product}</option>)}
              </select>
            </label>
            <label>{isExport ? 'Buyer country' : 'Supplier country'}
              <select disabled={tradeBusy} value={selection.country} onChange={event => change('country', event.target.value)}>
                <option value="">All countries</option>
                {COUNTRIES.map(country => <option key={country} value={country}>{country}</option>)}
              </select>
            </label>
          </div>
          <fieldset className="rbr-trade-contact-filters" disabled={tradeBusy}>
            <legend>Contact filters <span>Optional</span></legend>
            <div>
              {AVAILABILITY.map(([key, label]) => (
                <label key={key}>
                  <input type="checkbox" checked={selection[key]}
                    onChange={event => change(key, event.target.checked)} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="rbr-trade-actions rbr-trade-search-actions">
            <small>Results update automatically. Each match includes every selected contact detail.</small>
            <button type="button" className="rbr-trade-link" disabled={tradeBusy} onClick={clear}>Clear filters</button>
          </div>
        </div>
      </section>

      <div role="status" aria-atomic="true">
        {busy && <div className="rbr-trade-card" style={{ minHeight: loadingHeight }}>
          <h2>Updating results…</h2>
          <div aria-hidden="true" style={{
            height: Math.max(60, loadingHeight - 86),
            background: 'repeating-linear-gradient(#f2f5f9 0 16px, transparent 16px 36px)',
          }} />
        </div>}
        {error && <p className="rbr-trade-error">
          {error.message}{' '}
          {error.retryable && <button type="button" className="rbr-trade-link" disabled={tradeBusy}
            onClick={() => apply(currentFilters.current)}>Try again</button>}
        </p>}
        {result && <span className="rbr-trade-sr">{records(count)}</span>}
      </div>

      {result && <section ref={preview} className="rbr-trade-card" aria-labelledby="rbr-trade-matches">
        <div className="rbr-trade-heading rbr-trade-results">
          <h2 id="rbr-trade-matches">{records(count)}</h2>
          {count > 0 && <div className="rbr-trade-results-actions">
            <ShareSearch key={shareUrl} url={shareUrl} />
            <a className="rbr-trade-link" href="#rbr-trade-checkout">Price &amp; download <span aria-hidden="true">↓</span></a>
          </div>}
        </div>
        {count > 0 ? <>
          <p className="rbr-trade-muted">
            Showing {result.preview.length} of {fmt(count)}. Names and contact details are hidden.
            These are potential buyers. Purchases from India are unconfirmed.
          </p>
          <div className="rbr-trade-scroll" role="region" aria-label="Matching companies preview" tabIndex={0}>
            <table>
              <caption className="rbr-trade-sr">Matching importer records with contact availability</caption>
              <thead><tr>
                {['Company name', 'Company type', 'Product', 'Country', 'Phone', 'Email', 'Website', 'Address'].map(label =>
                  <th scope="col" key={label}>{label}</th>)}
              </tr></thead>
              <tbody>{result.preview.map((row, index) =>
                <tr key={index}>
                  <td className="rbr-trade-muted">Hidden in preview</td>
                  <td>{row.companyType}</td><td>{row.product}</td><td>{row.country}</td>
                  {AVAILABILITY.map(([key], i) => <td key={key}>
                    <span aria-hidden="true" className="rbr-trade-cell-label">{['Phone', 'Email', 'Website', 'Address'][i]}</span>
                    <Availability available={row[key]} />
                  </td>)}
                </tr>)}</tbody>
            </table>
          </div>
        </> : <div className="rbr-trade-empty">
          <p>{isExport ? 'Try a different product, country or combination of contact details.'
            : 'There are no supplier records for imports into India yet.'}</p>
          <button className="rbr-trade-outline" type="button" disabled={tradeBusy}
            onClick={() => apply(INITIAL)}>{isExport ? 'Show all export opportunities' : 'Explore exports'}</button>
        </div>}
      </section>}
      <div id="rbr-trade-checkout" tabIndex={-1}>
        <SaleCheckout count={count} selection={buildRequest(selection)} rupees={rupees}
          columns={<ColumnsInfo />} setTradeBusy={setTradeBusy} />
      </div>
    </main>
  );
}
