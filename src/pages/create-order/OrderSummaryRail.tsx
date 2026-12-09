import { useRef, useState, type KeyboardEvent } from 'react';
import { AlertTriangle, Banknote, FilePenLine, Minus, Pill, Plus, Trash2, User } from 'lucide-react';
import MedicineLabel from '../../components/MedicineLabel';
import {
  WHOLESALE_LABEL,
  WHOLESALE_LABEL_SHORT,
  lineContribution,
  lineCost,
  lineRevenue,
  marginPercent,
  money,
  type CRMPatient,
} from '../../context/AppContext';
import { basketMarginTone, clampPatientPricePence, formatGlanceMargin, linePriceError, nudgePatientPricePence, parsePatientPricePence } from '../../utils/commercial';
import { PATIENT_TOTAL_LABEL, WHOLESALE_COST_LABEL } from '../../utils/pricing';
import type { WizardProgress, WizardStep } from './types';
import { WIZARD_STEP_LABELS } from './types';

type BasketItem = {
  rxId: number;
  productId: string;
  name: string;
  qty: number;
  retail: number;
  cost: number | null;
};

type OrderSummaryRailProps = {
  progress: WizardProgress;
  patient: CRMPatient | null;
  focusedStep: number;
  draftBasketCount: number;
  quotedPatientTotals: { medicine: number; discount: number; total: number } | null;
  pricesLocked: boolean;
  rrpFor: (productId: string) => number | null;
  onSetLinePrice: (rxId: number, productId: string, retail: number) => void;
  /** Null until a current Curaleaf quote supplies wholesale cost and delivery. */
  draftBasketCosts: { wholesale: number; delivery: number } | null;
  pharmacyDelivery: number;
  draftBasketItems: BasketItem[];
  draftBasketIssues: Array<{ tone: 'blocked' | 'warning'; label: string } | null>;
  draftBasketBlockedCount: number;
  canEditBasketItems: boolean;
  selectedRxId: number | null;
  prescriptions: Array<{ id: number; entryMode: 'clinic' | 'manual' }>;
  onStepClick: (step: WizardStep) => void;
  onContinue: () => void;
  continueDisabled: boolean;
  onEditQuantity: (rxId: number, productId: string, qty: number) => void;
  onRemoveItem: (rxId: number, productId: string) => void;
};

const STEP_ICONS = {
  1: User,
  2: FilePenLine,
  3: Pill,
  4: Banknote,
} as const;

function nudgedPatientPrice(retail: number, deltaPounds: number, wholesale: number | null) {
  const currentPence = Math.round(retail * 100);
  const wholesalePence = wholesale == null ? 0 : Math.round(wholesale * 100);
  const nextPence = nudgePatientPricePence(currentPence, deltaPounds, wholesalePence);
  return {
    pounds: nextPence / 100,
    reason: nextPence === currentPence ? linePriceError(currentPence + deltaPounds * 100, wholesalePence) : null,
  };
}

/**
 * The patient price as a typed field. Enter or leaving the field commits it; a
 * number outside the band snaps to the wholesale floor or the 35% margin cap and
 * says so. Escape, or anything that is not a number, keeps the current price.
 */
function LinePriceField({ item, onCommit }: { item: BasketItem; onCommit: (pounds: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  // The note stays only while the price is still the one it snapped to.
  const [snap, setSnap] = useState<{ pence: number; note: string } | null>(null);
  const cancelled = useRef(false);
  const noteId = `rx-line-price-note-${item.rxId}-${item.productId}`;
  const snapNote = snap && snap.pence === Math.round(item.retail * 100) ? snap.note : null;

  const commit = () => {
    const typed = draft;
    setDraft(null);
    if (cancelled.current || typed == null) {
      cancelled.current = false;
      return;
    }
    // Tabbing through without typing leaves the price exactly as it was.
    if (typed === item.retail.toFixed(2)) return;
    const typedPence = parsePatientPricePence(typed);
    if (typedPence == null) return;
    const currentPence = Math.round(item.retail * 100);
    const nextPence = item.cost == null ? Math.max(0, typedPence) : clampPatientPricePence(typedPence, Math.round(item.cost * 100));
    if (nextPence > typedPence) setSnap({ pence: nextPence, note: `Raised to ${money(nextPence / 100)}, the wholesale cost.` });
    else if (nextPence < typedPence) setSnap({ pence: nextPence, note: `Lowered to ${money(nextPence / 100)}, the 35% margin limit.` });
    else setSnap(null);
    if (nextPence !== currentPence) onCommit(nextPence / 100);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') {
      cancelled.current = true;
      event.currentTarget.blur();
    }
  };

  return (
    <>
      <label className="rx-line-price">
        <span aria-hidden="true">£</span>
        <input
          type="text"
          aria-label={`Patient price for ${item.name}, in pounds`}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={draft ?? item.retail.toFixed(2)}
          aria-describedby={snapNote ? noteId : undefined}
          onFocus={event => {
            cancelled.current = false;
            setDraft(item.retail.toFixed(2));
            // Select after the click lands: Safari's mouseup otherwise drops the selection,
            // and typed digits were added to the old price instead of replacing it.
            const input = event.currentTarget;
            requestAnimationFrame(() => {
              if (document.activeElement === input) input.select();
            });
          }}
          onChange={event => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      </label>
      {snapNote ? <p className="rx-line-price__note" id={noteId} role="status">{snapNote}</p> : null}
    </>
  );
}

function continueLabel(focusedStep: number): string {
  if (focusedStep <= 1) return 'Continue to Prescription';
  if (focusedStep === 2) return 'Continue to Medicines';
  if (focusedStep === 3) return 'Continue to Payment';
  return 'Continue';
}

export default function OrderSummaryRail({
  progress,
  patient,
  focusedStep,
  draftBasketCount,
  quotedPatientTotals,
  draftBasketCosts,
  pricesLocked,
  rrpFor,
  pharmacyDelivery,
  draftBasketItems,
  draftBasketIssues,
  draftBasketBlockedCount,
  canEditBasketItems,
  selectedRxId,
  prescriptions,
  onStepClick,
  onContinue,
  continueDisabled,
  onEditQuantity,
  onRemoveItem,
  onSetLinePrice,
}: OrderSummaryRailProps) {
  const showContinue = focusedStep < 4;
  const pendingQuote = 'Quote Pending';
  const patientPrice = quotedPatientTotals?.medicine ?? null;
  const discount = quotedPatientTotals?.discount ?? 0;
  const patientTotal = quotedPatientTotals?.total ?? null;
  const medicineAfterDiscount = patientPrice == null ? null : patientPrice - discount;
  const grossMargin = draftBasketCosts == null || medicineAfterDiscount == null ? null : medicineAfterDiscount - draftBasketCosts.wholesale;

  return (
    <aside className="rx-order-summary-rail" aria-label="Order summary">
      {patient ? (
        <div className="rx-order-summary-rail__patient">
          <p className="section-label">Patient</p>
          <strong>{patient.name}</strong>
        </div>
      ) : null}

      <nav className="rx-order-summary-rail__steps" aria-label="Create order progress">
        {([1, 2, 3, 4] as WizardStep[]).map(step => {
          const complete = progress.steps[step].complete;
          const current = focusedStep === step;
          const unlocked = step <= progress.furthestUnlocked;
          const locked = !unlocked && !complete;
          const label = WIZARD_STEP_LABELS[step];
          const Icon = STEP_ICONS[step];
          return (
            <button
              key={step}
              type="button"
              className={`rx-order-summary-rail__step${complete ? ' is-complete' : ''}${current ? ' is-current' : ''}${locked ? ' is-locked' : ''}`}
              data-label={label}
              aria-label={label}
              aria-current={current ? 'step' : undefined}
              aria-disabled={locked}
              disabled={locked}
              onClick={() => onStepClick(step)}
            >
              <Icon size={16} aria-hidden="true" />
              <span className="rx-order-summary-rail__step-name">{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="rx-order-summary-rail__section rx-order-summary-rail__basket">
        <div className="rx-order-summary-rail__basket-head">
          <p className="section-label">Basket</p>
          {progress.basketUnlocked || progress.basketIsProvisional ? (
            <span className="rx-order-summary-rail__count">
              {draftBasketCount} item{draftBasketCount === 1 ? '' : 's'}
            </span>
          ) : null}
        </div>

        {progress.basketIsProvisional ? (
          <p className="rx-order-summary-rail__provisional" role="status">
            <AlertTriangle size={14} aria-hidden="true" />
            {draftBasketCount} medicine{draftBasketCount === 1 ? '' : 's'} carried forward — awaiting new prescription
          </p>
        ) : !progress.basketUnlocked ? (
          <p className="rx-order-summary-rail__locked">Authenticate the prescription before prices appear here.</p>
        ) : draftBasketCount === 0 ? (
          <p className="rx-order-summary-rail__locked">No medicines added yet.</p>
        ) : (
          <>
            <ul className="rx-order-summary-rail__items">
              {(prescriptions.length > 1 ? prescriptions : [{ id: selectedRxId ?? -1, entryMode: 'clinic' as const }]).flatMap((rx, rxIndex) => {
                const grouped = draftBasketItems
                  .map((item, index) => ({ item, index }))
                  .filter(entry => prescriptions.length > 1 ? entry.item.rxId === rx.id : true);
                if (!grouped.length) return [];
                const heading = prescriptions.length > 1 ? (
                  <li key={`rx-head-${rx.id}`} className="rx-order-summary-rail__rx-head">
                    {`Prescription ${rxIndex + 1} · ${rx.entryMode === 'manual' ? 'Manual' : 'Clinic'}`}
                  </li>
                ) : null;
                const rows = grouped.map(({ item, index }) => {
                const issue = draftBasketIssues[index];
                const packLabel = `${item.qty} pack${item.qty === 1 ? '' : 's'}`;
                const editable = canEditBasketItems && item.rxId === selectedRxId;
                return (
                  <li key={`${item.rxId}-${item.productId}`} className={issue ? `is-${issue.tone}` : undefined}>
                    <div className="rx-order-summary-rail__product">
                      <MedicineLabel name={item.name} />
                    </div>
                    <div className="rx-order-summary-rail__headline">
                      {editable ? null : <span>{packLabel}</span>}
                      {pricesLocked || !quotedPatientTotals ? (
                        <strong>{quotedPatientTotals ? money(lineRevenue(item)) : pendingQuote}</strong>
                      ) : (
                        <div className="rx-line-price-nudges" role="group" aria-label={`Adjust patient price for ${item.name}`}>
                          {(() => {
                            const nudge = nudgedPatientPrice(item.retail, -1, item.cost);
                            const label = `Decrease patient price for ${item.name} by £1`;
                            return (
                              <button type="button" className="rx-line-price-nudge" aria-label={label} title={nudge.reason ?? label} disabled={nudge.reason != null} onClick={() => onSetLinePrice(item.rxId, item.productId, nudge.pounds)}><Minus size={14} aria-hidden="true" /></button>
                            );
                          })()}
                          <LinePriceField item={item} onCommit={pounds => onSetLinePrice(item.rxId, item.productId, pounds)} />
                          {(() => {
                            const nudge = nudgedPatientPrice(item.retail, 1, item.cost);
                            const label = `Increase patient price for ${item.name} by £1`;
                            return (
                              <button type="button" className="rx-line-price-nudge" aria-label={label} title={nudge.reason ?? label} disabled={nudge.reason != null} onClick={() => onSetLinePrice(item.rxId, item.productId, nudge.pounds)}><Plus size={14} aria-hidden="true" /></button>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                    {(() => {
                      const rrp = rrpFor(item.productId);
                      if (rrp == null) return null;
                      return <p className="rx-line-price__rrp">RRP {money(rrp)}</p>;
                    })()}
                    {(() => {
                      if (item.cost == null) return null;
                      const message = linePriceError(Math.round(item.retail * 100), Math.round(item.cost * 100));
                      return message ? <p className="rx-order-summary-rail__issue" role="alert">{message}</p> : null;
                    })()}
                    {issue ? (
                      <p className="rx-order-summary-rail__issue">
                        <AlertTriangle size={12} aria-hidden="true" />
                        {issue.label}
                      </p>
                    ) : null}
                    <dl className="rx-order-summary-rail__economics">
                      <div>
                        <dt title={WHOLESALE_LABEL}>{WHOLESALE_LABEL_SHORT}</dt>
                        <dd>{quotedPatientTotals && item.cost !== null ? money(lineCost(item)) : 'Pending'}</dd>
                      </div>
                      <div>
                        <dt>Margin</dt>
                        <dd className={basketMarginTone(marginPercent(lineContribution(item), lineRevenue(item)))}>{quotedPatientTotals && lineContribution(item) != null ? formatGlanceMargin(lineContribution(item) ?? 0, lineRevenue(item)) : 'Pending'}</dd>
                      </div>
                    </dl>
                    {editable ? (
                      <div className="rx-order-summary-rail__edit">
                        <button type="button" className="icon-button" aria-label={`Reduce packs of ${item.name}`} disabled={item.qty <= 1} onClick={() => onEditQuantity(item.rxId, item.productId, item.qty - 1)}><Minus size={14} /></button>
                        <button type="button" className="icon-button" aria-label={`Add pack of ${item.name}`} disabled={item.qty >= 100} onClick={() => onEditQuantity(item.rxId, item.productId, item.qty + 1)}><Plus size={14} /></button>
                        <span className="rx-order-summary-rail__edit-qty" aria-live="polite">{packLabel}</span>
                        <button type="button" className="icon-button danger rx-order-summary-rail__edit-remove" aria-label={`Remove ${item.name}`} onClick={() => onRemoveItem(item.rxId, item.productId)}><Trash2 size={14} /></button>
                      </div>
                    ) : null}
                  </li>
                );
                });
                return heading ? [heading, ...rows] : rows;
              })}
            </ul>

            {draftBasketBlockedCount ? (
              <p className="rx-order-summary-rail__alert" role="status">
                <AlertTriangle size={14} aria-hidden="true" />
                {draftBasketBlockedCount} medicine{draftBasketBlockedCount === 1 ? ' is' : 's are'} unavailable.
              </p>
            ) : null}

            <dl className="rx-order-summary-rail__totals">
              <div>
                <dt>{WHOLESALE_COST_LABEL}</dt>
                <dd>{draftBasketCosts ? money(draftBasketCosts.wholesale) : 'Quote Pending'}</dd>
              </div>
              <div>
                <dt>Medicines Subtotal</dt>
                <dd>{patientPrice == null ? pendingQuote : money(patientPrice)}</dd>
              </div>
              {discount > 0 ? <div><dt>Discount</dt><dd>−{money(discount)}</dd></div> : null}
              {pharmacyDelivery > 0 ? <div><dt>Delivery Charge</dt><dd>{money(pharmacyDelivery)}</dd></div> : null}
              <div className="is-total">
                <dt>{PATIENT_TOTAL_LABEL}</dt>
                <dd>{patientTotal == null ? pendingQuote : money(patientTotal)}</dd>
              </div>
              <div className="rx-order-summary-rail__margin">
                <dt>Gross Profit</dt>
                <dd className={basketMarginTone(marginPercent(grossMargin, medicineAfterDiscount ?? 0))}>
                  {grossMargin == null || medicineAfterDiscount == null ? 'Pending' : formatGlanceMargin(grossMargin, medicineAfterDiscount)}
                </dd>
              </div>
            </dl>
          </>
        )}
      </div>

      {showContinue ? (
        <button
          type="button"
          className={`btn btn-primary rx-order-summary-rail__continue${continueDisabled ? '' : ' is-ready'}`}
          disabled={continueDisabled}
          onClick={onContinue}
        >
          {continueLabel(focusedStep)}
        </button>
      ) : null}
    </aside>
  );
}
