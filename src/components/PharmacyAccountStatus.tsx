import './PharmacyOnboarding.css';
import type { ReactNode } from 'react';
import { Clock3, DoorClosed, PauseCircle } from 'lucide-react';
import { holdMessageOrGeneric, PHARMACY_ACCOUNT_STATE_COPY, type HoldMessageView, type PharmacyAccountState } from '../onboarding/branchOnboarding';
import { OnboardingHoldBody } from '../onboarding/OnboardingHold';

const ICONS: Record<PharmacyAccountState, ReactNode> = {
  being_set_up: <Clock3 size={18} aria-hidden="true" />,
  on_hold: <PauseCircle size={18} aria-hidden="true" />,
  suspended: <PauseCircle size={18} aria-hidden="true" />,
  offboarded: <DoorClosed size={18} aria-hidden="true" />,
};

/**
 * The pharmacy's account status, in one place for all three states. Being set up shows
 * in the portal (the pharmacy carries on into its pre-live account). On hold and
 * Suspended have no portal access, so they show on the sign-in page instead. On hold
 * shows the message for the hold reason, or the generic one without it.
 */
export default function PharmacyAccountStatus({ state, hold, children }: { state: PharmacyAccountState; hold?: HoldMessageView | null; children?: ReactNode }) {
  const copy = PHARMACY_ACCOUNT_STATE_COPY[state];
  const held = state === 'on_hold' ? holdMessageOrGeneric(hold) : null;
  return (
    <section className={`pharmacy-account-status pharmacy-account-status--${state}`} role="status" aria-labelledby={`pharmacy-account-status-${state}`}>
      <span className="pharmacy-account-status__icon">{ICONS[state]}</span>
      <div className="pharmacy-account-status__text">
        <strong id={`pharmacy-account-status-${state}`}>{held ? held.heading : copy.title}</strong>
        {held ? <OnboardingHoldBody hold={held} /> : <p>{copy.body}</p>}
        {children ? <div className="pharmacy-account-status__actions">{children}</div> : null}
      </div>
    </section>
  );
}
