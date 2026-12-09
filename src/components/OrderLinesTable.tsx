import type { ReactNode } from 'react';
import { PATIENT_PRICE_LABEL, WHOLESALE_LABEL, formatMargin, marginPercent, marginToneClass, money, type LineItem } from '../context/AppContext';
import MedicineLabel from './MedicineLabel';
import PriceVsRrp from './PriceVsRrp';

/**
 * The medicines on an order, one row each: packs, what the patient paid (with Curaleaf's
 * RRP under it when the price differs), wholesale and margin. The patient record and the
 * order dialog both use it, so an order reads the same wherever it is opened.
 */
export default function OrderLinesTable({ lines, id, labelledBy, className, renderName }: {
  lines: readonly LineItem[];
  id?: string;
  labelledBy?: string;
  className?: string;
  /** Wraps the medicine name, for example to add its facts card. */
  renderName?: (item: LineItem, label: ReactNode) => ReactNode;
}) {
  return (
    <table className={`patient-order-lines${className ? ` ${className}` : ''}`} id={id} aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">Item</th>
          <th scope="col">Qty</th>
          <th scope="col">{PATIENT_PRICE_LABEL}</th>
          <th scope="col">{WHOLESALE_LABEL}</th>
          <th scope="col">Margin</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((item, index) => {
          const quantity = item.qty || 1;
          const patientTotal = item.retail * quantity;
          // Wholesale is quote-derived; when it is missing the margin is unknown, and an
          // unknown margin is shown as unknown.
          const costKnown = typeof item.cost === 'number' && item.cost > 0;
          const label = <MedicineLabel name={item.name} static />;
          return (
            <tr key={`${item.productId}-${index}`}>
              <th scope="row">{renderName ? renderName(item, label) : label}</th>
              <td>{quantity}</td>
              <td>
                {money(patientTotal)}
                {/* Curaleaf's RRP for the same packs, when the order's quote had one. */}
                <PriceVsRrp price={patientTotal} rrp={item.suggestedRetail != null ? item.suggestedRetail * quantity : null} />
              </td>
              <td>{costKnown ? money(item.cost! * quantity) : '—'}</td>
              <td className={`patient-order-lines__margin ${costKnown ? marginToneClass(marginPercent(patientTotal - item.cost! * quantity, patientTotal)) : ''}`.trimEnd()}>
                {costKnown
                  ? formatMargin(patientTotal - item.cost! * quantity, patientTotal)
                  : <span className="patient-order-lines__unknown">Awaiting Quote</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
