import { formatUkDateTime } from '../utils/ukDates';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Info, Package, RefreshCw, Search, ShieldCheck, Tags } from 'lucide-react';
import ProviderStatusNotice from '../components/ProviderStatusNotice';
import MedicineLabel from '../components/MedicineLabel';
import PriceVsRrp from '../components/PriceVsRrp';
import { WHOLESALE_LABEL, money, TYPE_LABELS, useApp } from '../context/AppContext';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { isCuraleafTestCatalogue } from '../utils/catalogueEstate';
import { curaleafPlacementUnlocked } from '../utils/curaleafPlacement';
import { catalogueStockLabel, catalogueStockStatus, catalogueStockToneClass } from '../utils/catalogueStock';
import { pharmacyPricePence, savedPharmacyPrices } from '../utils/commercial';
import { describeCatalogueMedicine } from '../utils/medicineLabel';
import { listedMedicineAsCatalogueItem, skusForCatalogueItem, useCuraleafProductList } from '../utils/curaleafProductList';

const LISTED_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const TYPE_FILTERS = ['All', 'oil', 'flos', 'capsule', 'lozenge', 'vape', 'other'] as const;
const PAGE_SIZE = 25;

const PENDING_LIVE_PRICE = 'Pending until the live price arrives from Curaleaf';

/** A price on Curaleaf's product list, before the pharmacy has a live connection. */
function PendingLivePrice() {
  return (
    <span className="pricing-pending" title={PENDING_LIVE_PRICE}>
      Pending
      <Info size={13} className="pricing-pending__icon" aria-label={PENDING_LIVE_PRICE} role="img" />
    </span>
  );
}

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

  // Before a pharmacy has a Curaleaf connection, the Catalogue shows Curaleaf's product list:
  // the range, with no prices. Once connected, it is exactly what Curaleaf's API returns.
  const showListed = state.catalogueSource !== 'curaleaf' && state.catalogueNotConnected;
  const productList = useCuraleafProductList();
  const catalogueRows = useMemo(() => (showListed
    ? (productList?.medicines ?? []).map(medicine => ({ product: listedMedicineAsCatalogueItem(medicine), skus: medicine.skus }))
    : state.catalogue.map(product => ({ product, skus: skusForCatalogueItem(product, productList) }))
  ).map(row => ({ ...row, described: describeCatalogueMedicine(row.product.name, row.product) })),
  [productList, showListed, state.catalogue]);

  // Curaleaf's API has no SKU: a live product finds its SKUs on the list by name and pack.
  // How many don't is for us, not the pharmacy.
  useEffect(() => {
    if (showListed || !productList || !state.catalogue.length) return;
    const unmatched = catalogueRows.filter(row => !row.skus.length).length;
    if (unmatched) console.info(`Curaleaf catalogue: ${unmatched} of ${catalogueRows.length} products have no SKU match on Curaleaf's product list.`);
  }, [catalogueRows, productList, showListed, state.catalogue.length]);

  const products = useMemo(() => catalogueRows.filter(({ product, described, skus }) => {
    const needle = query.trim().toLowerCase();
    const haystack = `${product.name} ${described.strength ?? ''} ${described.pack ?? ''} ${skus.join(' ')}`.toLowerCase();
    return (!needle || haystack.includes(needle)) && (typeFilter === 'All' || product.type === typeFilter);
  }), [catalogueRows, query, typeFilter]);

  const pageCount = Math.max(1, Math.ceil(products.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rangeStart = products.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE;
  const rangeEnd = Math.min(rangeStart + PAGE_SIZE, products.length);
  const pageProducts = products.slice(rangeStart, rangeEnd);
  // The pharmacy's own price per product, from its latest order. New orders start from it,
  // as typed: the price is the pharmacy's call.
  const savedPrices = savedPharmacyPrices(state);
  const yourPricePence = useMemo(() => new Map(products.slice(rangeStart, rangeEnd).map(({ product }) => [
    product.id,
    pharmacyPricePence(state.orders, state.currentOrganisationId, product.id, undefined, savedPrices),
  ])), [products, rangeStart, rangeEnd, state.orders, state.currentOrganisationId, savedPrices]);

  const inStockCount = catalogueRows.filter(({ product }) => catalogueStockStatus(product) === 'in').length;
  const pricedCount = catalogueRows.filter(({ product }) => product.retail > 0).length;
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
            <strong>Suggested prices are supplied by Curaleaf and are read-only.</strong>
            <em>Your Price is the price on your latest order for each medicine, or Curaleaf's suggested price until you change it. New orders start from it. {WHOLESALE_LABEL} and stock availability come from the shared Curaleaf quote bank when available, and are confirmed for exact pack quantities at checkout.</em>
          </span>
        </div>
        <dl className="pricing-position" aria-label="Curaleaf catalogue position">
          <div><dt>Products</dt><dd>{catalogueRows.length}</dd></div>
          <div><dt>In Stock</dt><dd>{inStockCount}</dd></div>
          <div><dt>Priced</dt><dd>{pricedCount}</dd></div>
        </dl>
      </section>

      {state.catalogueLoading ? (
        <ProviderStatusNotice state="loading" title="Refreshing Curaleaf catalogue" detail="The latest products and suggested prices are being retrieved." />
      ) : state.catalogueError ? (
        <ProviderStatusNotice
          title="Curaleaf information is temporarily delayed"
          detail="Try again now. If this continues, contact your HHH administrator; pharmacy staff do not need to change any connection settings."
          action={retryAction}
        />
      ) : showListed ? (
        <ProviderStatusNotice
          state="waiting"
          title="Curaleaf's product list"
          detail={`Curaleaf's product list${productList ? `, ${LISTED_DATE.format(new Date(`${productList.receivedAt}T00:00:00Z`))}` : ''}. Prices appear when your pharmacy connects to Curaleaf live.`}
        />
      ) : state.catalogueSource === 'training' ? (
        <ProviderStatusNotice
          state="waiting"
          title="Demo medicines"
          detail="Local preview: the training catalogue. Add &prelive=1 to the address to see Curaleaf's product list, as a pharmacy not yet connected sees it."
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
            <input className="input" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search name or strength" aria-label="Search Curaleaf catalogue" />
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
        <div className="pricing-table pricing-table--readonly" data-tour="catalogue-table" role="table" aria-label="Curaleaf products: name, strength, pack size, your price and wholesale" tabIndex={0}>
          <div className="pricing-table__head" role="row">
            <span role="columnheader">Name</span>
            <span role="columnheader">Strength</span>
            <span role="columnheader">Pack Size</span>
            <span role="columnheader">Stock Status</span>
            <span role="columnheader">Your Price</span>
            <span role="columnheader">{WHOLESALE_LABEL}</span>
          </div>
          {products.length === 0 ? (
            <div className="pricing-empty">
              <Search size={20} />
              <span><strong>No products match</strong><small>Change the search or product type.</small></span>
            </div>
          ) : pageProducts.map(({ product, described }, index) => {
            const stock = catalogueStockStatus(product);
            const yourPence = yourPricePence.get(product.id) ?? null;
            return (
            <div className="pricing-row pricing-row--readonly" role="row" key={product.id} style={{ '--stagger-index': index } as CSSProperties}>
              <span className="pricing-product" role="cell">
                <MedicineLabel name={product.name} entry={product} nameOnly />
                <small><Tags size={12} /> {TYPE_LABELS[product.type] || product.type}</small>
              </span>
              <span className="pricing-strength" role="cell" title={described.strength ?? undefined}>
                {/* Shown on a phone only, where the column headers are hidden. */}
                <small className="pricing-cell-label">Strength</small>
                {described.strength ?? '—'}
              </span>
              <span className="pricing-pack" role="cell">
                <Package size={14} aria-hidden="true" />
                <strong>{described.pack ?? '—'}</strong>
              </span>
              <span className={`pricing-stock ${showListed ? '' : catalogueStockToneClass(stock)}`} role="cell">
                {showListed ? '—' : <><i aria-hidden="true" />{catalogueStockLabel(stock)}</>}
              </span>
              <span className="pricing-your-price" role="cell">
                {/* Shown on a phone only, where the column headers are hidden. */}
                <small className="pricing-your-price__label">Your Price</small>
                {showListed ? (
                  <PendingLivePrice />
                ) : yourPence != null && !(product.retail > 0 && yourPence === Math.round(product.retail * 100)) ? (
                  // The pharmacy's own price, with Curaleaf's suggested price and the gap under it.
                  <>
                    <strong>{money(yourPence / 100)}</strong>
                    <PriceVsRrp price={yourPence / 100} rrp={product.retail} />
                  </>
                ) : product.retail > 0 ? (
                  <>
                    <strong>{money(product.retail)}</strong>
                    <small className="pricing-your-price__note">Suggested price</small>
                  </>
                ) : (
                  <strong>Not supplied</strong>
                )}
              </span>
              <span className="pricing-cost" role="cell">
                {showListed ? <PendingLivePrice /> : <strong>{product.cost && product.cost > 0 ? money(product.cost) : 'Confirmed by quote'}</strong>}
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
