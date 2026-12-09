import { formatUkDateTime } from '../utils/ukDates';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, CircleDollarSign, Package, RefreshCw, Search, ShieldCheck, Tags } from 'lucide-react';
import ProviderStatusNotice from '../components/ProviderStatusNotice';
import MedicineLabel from '../components/MedicineLabel';
import PriceVsRrp from '../components/PriceVsRrp';
import { WHOLESALE_LABEL, money, TYPE_LABELS, useApp } from '../context/AppContext';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { isCuraleafTestCatalogue } from '../utils/catalogueEstate';
import { curaleafPlacementUnlocked } from '../utils/curaleafPlacement';
import { catalogueStockLabel, catalogueStockStatus, catalogueStockToneClass } from '../utils/catalogueStock';
import { pharmacyPricePence } from '../utils/commercial';

const TYPE_FILTERS = ['All', 'oil', 'flos', 'capsule', 'lozenge', 'vape', 'other'] as const;
const PAGE_SIZE = 25;

export default function FormularyPricing() {
  const { state, dispatch } = useApp();
  // Demo mode and local preview both run on the demo data set, so neither writes to the server.
  const sandboxPortal = isLocalPortalPreview || state.demoMode;
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('All');
  const [page, setPage] = useState(1);
  const ledgerRef = useRef<HTMLElement>(null);
  const placementUnlocked = curaleafPlacementUnlocked({
    workspaceMode: state.workspaceMode,
    localPreview: sandboxPortal,
    catalogueSource: state.catalogueSource,
    catalogueEnvironment: state.catalogueEnvironment,
    organisationId: state.currentOrganisationId,
  });

  const products = useMemo(() => state.catalogue.filter(product => {
    const needle = query.trim().toLowerCase();
    const matchesQuery = !needle || `${product.name} ${product.unit ?? ''}`.toLowerCase().includes(needle);
    return matchesQuery && (typeFilter === 'All' || product.type === typeFilter);
  }), [query, state.catalogue, typeFilter]);

  const pageCount = Math.max(1, Math.ceil(products.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rangeStart = products.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE;
  const rangeEnd = Math.min(rangeStart + PAGE_SIZE, products.length);
  const pageProducts = products.slice(rangeStart, rangeEnd);
  // The pharmacy's own price per product, from its latest order. New orders start from it,
  // pulled into the wholesale-to-35%-margin band (prefillPatientPricePence), as the notice says.
  const yourPricePence = useMemo(() => new Map(products.slice(rangeStart, rangeEnd).map(product => [
    product.id,
    pharmacyPricePence(state.orders, state.currentOrganisationId, product.id),
  ])), [products, rangeStart, rangeEnd, state.orders, state.currentOrganisationId]);

  const inStockCount = state.catalogue.filter(product => catalogueStockStatus(product) === 'in').length;
  const pricedCount = state.catalogue.filter(product => product.retail > 0).length;
  const updatedAt = state.catalogueUpdatedAt
    ? formatUkDateTime(state.catalogueUpdatedAt)
    : null;

  useEffect(() => {
    setPage(1);
  }, [query, typeFilter]);

  useEffect(() => {
    if (state.navigationTarget?.kind !== 'catalogue') return;
    setTypeFilter('All');
    setQuery(state.navigationTarget.query);
    setPage(1);
    dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
  }, [dispatch, state.navigationTarget]);

  const retryAction = (
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => dispatch({ type: 'REQUEST_CATALOGUE_REFRESH' })}>
      <RefreshCw size={14} aria-hidden="true" /> Try Again
    </button>
  );

  const goToPage = (nextPage: number) => {
    setPage(nextPage);
    ledgerRef.current?.scrollIntoView({ block: 'start' });
  };

  return (
    <div className="page-body formulary-pricing-workspace" data-tour="catalogue">
      <section className="pricing-brief pricing-brief--readonly">
        <div className="pricing-brief__copy">
          <span className="pricing-brief__icon"><ShieldCheck size={18} /></span>
          <span>
            <small>Curaleaf-Managed Catalogue</small>
            <strong>RRP is supplied by Curaleaf and is read-only.</strong>
            <em>Your Price is the price on your latest order for each medicine. New orders start from it, kept between the wholesale cost and the 35% margin limit. {WHOLESALE_LABEL} and stock availability come from the shared Curaleaf quote bank when available, and are confirmed for exact pack quantities at checkout.</em>
          </span>
        </div>
        <dl className="pricing-position" aria-label="Curaleaf catalogue position">
          <div><dt>Products</dt><dd>{state.catalogue.length}</dd></div>
          <div><dt>In Stock</dt><dd>{inStockCount}</dd></div>
          <div><dt>RRP</dt><dd>{pricedCount}</dd></div>
        </dl>
      </section>

      {state.catalogueLoading ? (
        <ProviderStatusNotice state="loading" title="Refreshing Curaleaf catalogue" detail="The latest products and RRP are being retrieved." />
      ) : state.catalogueError ? (
        <ProviderStatusNotice
          title="Curaleaf information is temporarily delayed"
          detail="Try again now. If this continues, contact your HHH administrator; pharmacy staff do not need to change any connection settings."
          action={retryAction}
        />
      ) : state.catalogueSource !== 'curaleaf' ? (
        <ProviderStatusNotice
          title="Catalogue has not loaded"
          detail="Try again now. If it remains unavailable, contact your HHH administrator; pharmacy staff do not need to change any connection settings."
          action={retryAction}
        />
      ) : isCuraleafTestCatalogue(state.catalogueSource, state.catalogueEnvironment) ? (
        <ProviderStatusNotice
          state="waiting"
          title="Curaleaf Test Catalogue"
          detail={placementUnlocked
            ? 'Prices and stock are from the sandbox estate. Send for payment and Curaleaf placement use these sandbox keys.'
            : 'Prices and stock are from the sandbox estate. Create order uses this table as a training preview until Curaleaf is live.'}
        />
      ) : null}

      <section className="pricing-ledger" ref={ledgerRef}>
        <header className="pricing-ledger__header">
          <div>
            <small>Curaleaf Catalogue</small>
            <strong>
              {products.length === 0
                ? 'No products to show'
                : `Showing ${rangeStart + 1}–${rangeEnd} of ${products.length}`}
              {updatedAt ? (
                <time className="pricing-ledger__refreshed" dateTime={state.catalogueUpdatedAt ?? undefined}>
                  {' '}· Refreshed {updatedAt}
                </time>
              ) : null}
            </strong>
          </div>
          <label className="pricing-search">
            <Search size={15} />
            <input className="input" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search product or strength" aria-label="Search Curaleaf catalogue" />
          </label>
        </header>

        <div className="pricing-type-filter" role="group" aria-label="Filter formulary by type">
          {TYPE_FILTERS.map(type => (
            <button type="button" key={type} aria-pressed={typeFilter === type} onClick={() => setTypeFilter(type)}>
              {type === 'All' ? 'All Products' : TYPE_LABELS[type] || type}
            </button>
          ))}
        </div>

        {/* Focusable so a keyboard can scroll it sideways when it is wider than the ledger. */}
        <div className="pricing-table pricing-table--readonly" role="table" aria-label="Curaleaf products, RRP, your price and wholesale" tabIndex={0}>
          <div className="pricing-table__head" role="row">
            <span role="columnheader">Product</span>
            <span role="columnheader">Pack</span>
            <span role="columnheader">Stock Status</span>
            <span role="columnheader">SKU</span>
            <span role="columnheader">RRP</span>
            <span role="columnheader">Your Price</span>
            <span role="columnheader">{WHOLESALE_LABEL}</span>
          </div>
          {products.length === 0 ? (
            <div className="pricing-empty">
              <Search size={20} />
              <span><strong>No products match</strong><small>Change the search or product type.</small></span>
            </div>
          ) : pageProducts.map((product, index) => {
            const stock = catalogueStockStatus(product);
            const yourPence = yourPricePence.get(product.id) ?? null;
            return (
            <div className="pricing-row pricing-row--readonly" role="row" key={product.id} style={{ '--stagger-index': index } as CSSProperties}>
              <span className="pricing-product" role="cell">
                <MedicineLabel name={product.name} />
                <small><Tags size={12} /> {TYPE_LABELS[product.type] || product.type}</small>
              </span>
              <span className="pricing-pack" role="cell">
                <Package size={14} aria-hidden="true" />
                <strong>{product.packSize ?? '—'} {product.unit ?? 'units'}</strong>
              </span>
              <span className={`pricing-stock ${catalogueStockToneClass(stock)}`} role="cell">
                <i aria-hidden="true" />{catalogueStockLabel(stock)}
              </span>
              <span className="pricing-sku" role="cell">{product.sku?.trim() || '—'}</span>
              <span className="pricing-patient-price" role="cell">
                <CircleDollarSign size={14} aria-hidden="true" />
                <strong>{product.retail > 0 ? money(product.retail) : 'Not supplied'}</strong>
              </span>
              <span className="pricing-your-price" role="cell">
                {/* Shown on a phone only, where the column headers are hidden. */}
                <small className="pricing-your-price__label">Your Price</small>
                {yourPence != null ? (
                  <>
                    <strong>{money(yourPence / 100)}</strong>
                    <PriceVsRrp price={yourPence / 100} rrp={product.retail} />
                  </>
                ) : (
                  <small>Uses RRP</small>
                )}
              </span>
              <span className="pricing-cost" role="cell">
                <strong>{product.cost && product.cost > 0 ? money(product.cost) : 'Confirmed by quote'}</strong>
              </span>
            </div>
            );
          })
        }
        </div>
        {products.length > PAGE_SIZE ? (
          <nav className="pricing-pagination" aria-label="Catalogue pages">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={currentPage <= 1}
              onClick={() => goToPage(currentPage - 1)}
            >
              <ChevronLeft size={14} aria-hidden="true" /> Previous
            </button>
            <span>Page {currentPage} of {pageCount}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={currentPage >= pageCount}
              onClick={() => goToPage(currentPage + 1)}
            >
              Next <ChevronRight size={14} aria-hidden="true" />
            </button>
          </nav>
        ) : null}
      </section>
    </div>
  );
}
