import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { useModalFocus } from '../accessibility/useModalFocus';

export type ConfirmDialogProps = {
  title?: string;
  /** What will happen, in one or two sentences. No patient names: the record already shows them. */
  body: string;
  confirmLabel?: string;
  closeLabel?: string;
  /** danger for cancel, delete and remove; primary for anything else. */
  tone?: 'danger' | 'primary';
  icon?: LucideIcon;
  /** A statement staff must tick before Continue works, e.g. accepting prices are fixed. */
  acknowledge?: string;
  busy?: boolean;
  busyLabel?: string;
  onClose: () => void;
  onConfirm: () => void;
};

export type ConfirmRequest = Omit<ConfirmDialogProps, 'onClose' | 'busy' | 'busyLabel'>;

/**
 * Put a confirm in front of a button: `ask({ body, onConfirm })` opens it, Continue
 * closes it and runs `onConfirm`. The button underneath shows its own busy label, so
 * the dialog does not wait for the request. Render `dialog` anywhere in the component.
 */
export function useConfirmStep(): { dialog: ReactNode; ask: (request: ConfirmRequest) => void } {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const dialog = request ? (
    <ConfirmDialog
      {...request}
      onClose={() => setRequest(null)}
      onConfirm={() => {
        setRequest(null);
        request.onConfirm();
      }}
    />
  ) : null;
  return { dialog, ask: setRequest };
}

/**
 * The last check before something that can't be undone, sends something out of the
 * app, or records money. One pattern everywhere: "Are you sure?", what will happen,
 * then Close and Continue. Close takes focus first, so Enter never confirms by accident.
 *
 * It is portalled to the body. Over an order or patient record, RecordDialog leaves
 * Escape and focus to it while it is open (see CONFIRM_OVER_RECORD).
 */
export default function ConfirmDialog({
  title = 'Are you sure?',
  body,
  confirmLabel = 'Continue',
  closeLabel = 'Close',
  tone = 'primary',
  icon: Icon,
  acknowledge,
  busy = false,
  busyLabel,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const blocked = Boolean(acknowledge) && !acknowledged;
  const backdropRef = useModalFocus<HTMLDivElement>(true, () => { if (!busy) onClose(); });
  return createPortal(
    <div ref={backdropRef} className="confirm-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className={`confirm-dialog confirm-dialog--${tone}${Icon ? '' : ' confirm-dialog--plain'}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-dialog-title" aria-describedby="confirm-dialog-body">
        {Icon ? <span className="confirm-dialog__icon" aria-hidden="true"><Icon size={20} /></span> : null}
        <div>
          <h2 id="confirm-dialog-title">{title}</h2>
          <p id="confirm-dialog-body">{body}</p>
          {acknowledge ? (
            <label className="confirm-dialog__acknowledge">
              <input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />
              <span>{acknowledge}</span>
            </label>
          ) : null}
        </div>
        <footer>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{closeLabel}</button>
          <button type="button" className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || blocked} onClick={onConfirm}>
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
