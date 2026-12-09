import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { CatalogueItem } from '../context/AppContext';
import { describeCatalogueMedicine, medicineDetailLine } from '../utils/medicineLabel';

function prefersReducedMotion() {
  return typeof window !== 'undefined' && (
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || document.documentElement.getAttribute('data-reduced-motion') === 'true'
  );
}

function PendulumText({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const text = textRef.current;
    if (!frame || !text) return;

    const measure = () => {
      if (prefersReducedMotion()) {
        setShift(0);
        return;
      }
      const overflow = text.scrollWidth - frame.clientWidth;
      setShift(overflow > 6 ? overflow : 0);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children]);

  return (
    <span
      ref={frameRef}
      className={['pendulum-text', className].filter(Boolean).join(' ')}
      data-overflow={shift > 0 ? 'true' : undefined}
      style={shift > 0 ? { '--pendulum-shift': `-${shift}px` } as CSSProperties : undefined}
      title={title}
    >
      <span ref={textRef} className="pendulum-text__inner">{children}</span>
    </span>
  );
}

/**
 * A medicine as Name, then one muted line: strength and pack size ("THC 27% · CBD <1% · 10 g").
 * The strength is read out of Curaleaf's name; the pack comes from the catalogue entry when
 * one is given. The full Curaleaf name is the tooltip.
 *
 * `static` drops the pendulum. Dense record tables — the patient CRM order lines
 * especially — put a dozen of these on screen at once, and a dozen names sliding
 * back and forth reads as broken rather than helpful. There the name truncates
 * and the full text lives in the tooltip instead.
 *
 * `nameOnly` leaves the detail line out, for tables that give strength and pack their own columns.
 */
export default function MedicineLabel({
  name,
  entry,
  static: isStatic = false,
  nameOnly = false,
}: {
  name: string;
  entry?: Pick<CatalogueItem, 'packSize' | 'unit' | 'form' | 'type'> | null;
  static?: boolean;
  nameOnly?: boolean;
}) {
  const described = describeCatalogueMedicine(name, entry);
  const detail = nameOnly ? '' : medicineDetailLine(described);
  const tooltip = described.curaleafName || described.name;
  if (isStatic) {
    return (
      <>
        <strong className="medicine-label__static" title={tooltip}>{described.name}</strong>
        {detail ? (
          <span className="medicine-label__strength medicine-label__static" title={tooltip}>{detail}</span>
        ) : null}
      </>
    );
  }
  return (
    <>
      <strong>
        <PendulumText title={tooltip}>{described.name}</PendulumText>
      </strong>
      {detail ? (
        <span className="medicine-label__strength">
          <PendulumText title={tooltip}>{detail}</PendulumText>
        </span>
      ) : null}
    </>
  );
}
