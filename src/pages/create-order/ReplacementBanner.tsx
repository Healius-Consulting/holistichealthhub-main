import { ShieldCheck } from 'lucide-react';
import { orderReference, type PatientOrder } from '../../context/AppContext';
import { prescriptionReference } from '../../utils/orderReference';
import { replacementBannerState } from '../../utils/replacementPrescriptionCopy';

const REPLACEMENT_REASONS: Record<string, string> = {
  cancelled: 'Curaleaf Cancelled',
  rejected: 'Curaleaf Rejected',
  expired: 'Prescription Expired',
};

/** The prescription being replaced when one prescription leaves a shared order, else the order. */
function replacedReference(activeOrder: PatientOrder, source: PatientOrder | null) {
  if (!source) return `#${activeOrder.redoContext!.originalOrderId}`;
  const index = source.prescriptions.findIndex(rx => rx.id === activeOrder.redoContext?.originalPrescriptionId);
  return index >= 0 && source.prescriptions.length > 1 ? prescriptionReference(source, index) : orderReference(source);
}

type ReplacementBannerProps = {
  activeOrder: PatientOrder;
  activeOrderRef: string;
  redoSourceOrder: PatientOrder | null;
  medicineCount: number;
};

export default function ReplacementBanner({
  activeOrder,
  activeOrderRef,
  redoSourceOrder,
  medicineCount,
}: ReplacementBannerProps) {
  const banner = replacementBannerState(activeOrder.prescriptions[0]);
  return (
    <section className="rx-replacement-context card" aria-label={`Replacement order ${activeOrderRef}`}>
      <span className="rx-replacement-context__mark">{activeOrderRef.replace(/^#\d+/, '')}</span>
      <span className="rx-replacement-context__identity">
        <p className="section-label">Replacement Prescription</p>
        <strong>Order {activeOrderRef}</strong>
        <small>
          Replaces {replacedReference(activeOrder, redoSourceOrder)}
          {' · '}{REPLACEMENT_REASONS[activeOrder.redoContext!.reason] ?? 'Replacement'}
        </small>
      </span>
      <span className="rx-replacement-context__carry">
        <strong>{medicineCount} medicine{medicineCount === 1 ? '' : 's'} carried forward</strong>
        <small>{banner.serialDetail}</small>
      </span>
      <span className="rx-replacement-context__next">
        <ShieldCheck size={15} />
        <span>
          <strong>{banner.serialCarried ? banner.scanTitle : banner.serialTitle}</strong>
          <small>{banner.serialCarried ? banner.scanDetail : banner.serialDetail}</small>
        </span>
      </span>
    </section>
  );
}
