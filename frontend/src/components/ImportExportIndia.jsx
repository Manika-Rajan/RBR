import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  const rupees = Math.ceil(count * 1723 / 100);
  return { rupees, credits: rupees / 10 };
}
const fmt = n => n.toLocaleString('en-IN');

export function buildRequest(selection) {
  if (!['IMPORTS', 'EXPORTS'].includes(selection.tradeType) ||
      (selection.country !== '' && !COUNTRIES.includes(selection.country)) ||
      (selection.product !== '' && !PRODUCTS.includes(selection.product))) {
    throw new Error('Invalid search options');
  }
  const filters = {};
  if (selection.country) filters.country = selection.country;
  if (selection.product) filters.product = selection.product;
  AVAILABILITY.forEach(([key]) => {
    if (selection[key] === true) filters[key] = true;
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
    cache: 'no-store',
  });
  if (!response.ok) {
    const message = response.status === 429
      ? 'Too many requests. Please wait a moment and search again.'
      : 'Live search is temporarily unavailable. Please try again.';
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

function ColumnsInfo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="rbr-trade-tooltip"
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') setOpen(false);
      }}>
      <button type="button" className="rbr-trade-field-button"
        aria-expanded={open} aria-controls="rbr-india-column-list"
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)}>
        {FIELDS.length} columns <span aria-hidden="true">ⓘ</span>
      </button>
      {open && <div className="rbr-trade-pop" id="rbr-india-column-list">
        <b>Planned downloadable fields</b>
        <ol>{FIELDS.map(field => <li key={field}>{field}</li>)}</ol>
        <small>Some fields may be blank. Download functionality is not yet enabled.</small>
        <button type="button" className="rbr-trade-link" onClick={() => setOpen(false)}>Close</button>
      </div>}
    </div>
  );
}

export default function ImportExportIndia() {
  const [selection, setSelection] = useState(INITIAL);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const active = useRef(null);
  const revision = useRef(0);

  const cancel = useCallback(() => {
    revision.current += 1;
    if (active.current) active.current.abort();
    active.current = null;
  }, []);

  const run = useCallback(async next => {
    cancel();
    const id = revision.current;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    setDirty(false);
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const data = await liveSearch(next, controller.signal);
      if (revision.current === id) setResult(data);
    } catch (err) {
      if (revision.current === id) {
        setError(err.name === 'AbortError'
          ? 'Search timed out. Please try again.'
          : err.publicMessage || 'Unable to load live data. Please try again.');
      }
    } finally {
      clearTimeout(timeout);
      if (revision.current === id) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [cancel]);

  useEffect(() => {
    run(INITIAL);
    return cancel;
  }, [run, cancel]);

  function change(key, value) {
    cancel();
    setSelection(previous => ({ ...previous, [key]: value }));
    setResult(null);
    setError('');
    setBusy(false);
    setDirty(true);
  }

  function switchTrade(tradeType) {
    if (tradeType === selection.tradeType) return;
    const next = { ...selection, tradeType };
    setSelection(next);
    run(next);
  }

  function clear() {
    const next = { ...INITIAL, tradeType: selection.tradeType };
    setSelection(next);
    run(next);
  }

  const count = result ? result.totalCount : null;
  const { rupees, credits } = quote(count ?? 0);

  return (
    <main className="rbr-trade">
      <section className="rbr-trade-hero">
        <h1>India Import &amp; Export Database</h1>
        <p>Discover potential international buyers and suppliers for your business.</p>
      </section>

      <section className="rbr-trade-card">
        <div className="rbr-trade-tabs" role="group" aria-label="Trade type">
          {['IMPORTS', 'EXPORTS'].map(trade => (
            <button key={trade} type="button" aria-pressed={selection.tradeType === trade}
              className={selection.tradeType === trade ? 'active' : ''}
              onClick={() => switchTrade(trade)}>
              {trade === 'IMPORTS' ? 'Imports' : 'Exports'}
            </button>
          ))}
        </div>
        <form onSubmit={event => { event.preventDefault(); if (!busy) run(selection); }}>
          <div className="rbr-trade-filters rbr-trade-company-filters">
            <label>Product
              <select value={selection.product} onChange={event => change('product', event.target.value)}>
                <option value="">All products</option>
                {PRODUCTS.map(product => <option key={product} value={product}>{product}</option>)}
              </select>
            </label>
            <label>Trading partner country
              <select value={selection.country} onChange={event => change('country', event.target.value)}>
                <option value="">All countries</option>
                {COUNTRIES.map(country => <option key={country} value={country}>{country}</option>)}
              </select>
            </label>
          </div>
          <fieldset className="rbr-trade-contact-filters">
            <legend>Contact information required</legend>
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
          <div className="rbr-trade-actions">
            <button type="button" className="rbr-trade-link" onClick={clear}>Clear filters</button>
            <button type="submit" className="rbr-trade-primary" disabled={busy}>
              {busy ? 'Searching…' : 'Search Database'}
            </button>
          </div>
        </form>
      </section>

      <div aria-live="polite" aria-atomic="true">
        {busy && <p className="rbr-trade-muted">Retrieving live database results…</p>}
        {dirty && <p className="rbr-trade-muted">Filters changed. Select Search Database to see updated results.</p>}
        {error && <p role="alert" className="rbr-trade-error">{error}</p>}
      </div>

      {result && <>
        <section className="rbr-trade-card">
          <div className="rbr-trade-heading">
            <h2>{fmt(count)} matching records</h2>
            <span>{selection.tradeType === 'IMPORTS' ? 'Imports' : 'Exports'}</span>
          </div>
          {count > 0 ? <>
            <p className="rbr-trade-muted">Showing {result.preview.length} live masked records. These are potential buyers, not confirmed buyers of Indian products.</p>
            <div className="rbr-trade-scroll">
              <table>
                <thead><tr>
                  {['Company name', 'Company type', 'Product', 'Country', 'Phone', 'Email', 'Website', 'Address'].map(label =>
                    <th scope="col" key={label}>{label}</th>)}
                </tr></thead>
                <tbody>{result.preview.map((row, index) =>
                  <tr key={index}>
                    <td className="rbr-trade-muted">{row.companyName}</td>
                    <td>{row.companyType}</td><td>{row.product}</td><td>{row.country}</td>
                    {AVAILABILITY.map(([key]) => <td key={key}><Availability available={row[key]} /></td>)}
                  </tr>)}</tbody>
              </table>
            </div>
          </> : <p className="rbr-trade-muted">{selection.tradeType === 'IMPORTS'
            ? 'No eligible import opportunities are listed yet.'
            : 'No matching records. Try changing or clearing your filters.'}</p>}
        </section>

        <section className="rbr-trade-card">
          <h2>Complete Dataset Details</h2>
          <div className="rbr-trade-details">
            <div><small>Matching records</small><strong>{fmt(count)}</strong></div>
            <div><small>Data fields</small><ColumnsInfo /></div>
            <div><small>File format</small><strong>Excel / CSV</strong></div>
          </div>
          <div className="rbr-trade-purchase">
            <div>
              <small>Total Dataset Price</small>
              <strong className="rbr-trade-price">₹{fmt(rupees)}</strong>
              <button type="button" className="rbr-trade-primary" disabled>Buy &amp; Download</button>
              <small>Online payment not yet enabled</small>
            </div>
            <div>
              <button type="button" className="rbr-trade-outline" disabled>Download ({credits.toFixed(1)} credits)</button>
              <div className="rbr-trade-wallet">
                <small>Available credits: —</small>
                <button type="button" className="rbr-trade-mini" disabled>+ Purchase Credits</button>
              </div>
            </div>
          </div>
          <p className="rbr-trade-muted rbr-trade-purchase-note">Live search is available. Purchases, credits and downloads will be enabled after secure checkout is ready.</p>
        </section>
      </>}
    </main>
  );
}
