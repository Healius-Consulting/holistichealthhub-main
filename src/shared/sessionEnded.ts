/**
 * Whether an API refusal ends the staff session. 403 TERMS_ACCEPTANCE_REQUIRED never does:
 * it reopens the Partner Terms login gate instead (api.ts, `hhh:terms-required`).
 */
export function shouldDispatchSessionEnded(status: number, code: string | undefined, pathname: string): boolean {
  if (code === 'TERMS_ACCEPTANCE_REQUIRED' || code === 'TERMS_CHECK_UNAVAILABLE') return false;
  // HHH suspended this pharmacy, or put it on hold: end the session wherever the staff member is.
  if (status === 403 && (code === 'PHARMACY_SUSPENDED' || code === 'PHARMACY_ON_HOLD' || code === 'PHARMACY_OFFBOARDED')) return pathname !== '/login' && pathname !== '/reset-password';
  if (status !== 401) return false;
  // A vendor rejecting API keys is not a staff-session failure. Older API builds
  // still return that rejection as 401, which was signing the user out on save.
  if (code === 'APP_CHECK_REQUIRED' || code === 'WORLDPAY_CREDENTIALS_REJECTED' || code === 'CURALEAF_CREDENTIALS_REJECTED') return false;
  if (pathname === '/login' || pathname === '/reset-password') return false;
  return true;
}
