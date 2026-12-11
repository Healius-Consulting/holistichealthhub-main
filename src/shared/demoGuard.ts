/**
 * Demo mode must never reach the server. While it is on, every write to the real API is a bug:
 * demo changes belong in the local demo store (src/training/demoMode.ts), so the API client
 * throws instead of sending. Reads stay allowed.
 *
 * Signing in, keeping the session alive and signing out are not demo data, so /v1/auth/ is exempt:
 * without it the session would lock mid-demo and Sign out would fail. Nor is the Partner Terms
 * login gate, which must be signable whatever mode the pharmacy left the portal in, nor the
 * record that the branch opened the demo account (it ticks the real checklist, and is sent as
 * demo mode starts, so it can land just after the guard goes up).
 */
let demoWritesBlocked = false;

export class DemoModeWriteError extends Error {
  constructor(method: string, path: string) {
    super(`Demo mode blocked a ${method} to ${path}. Nothing in demo mode is sent to the server.`);
    this.name = 'DemoModeWriteError';
  }
}

export function setDemoNetworkGuard(blocked: boolean) {
  demoWritesBlocked = blocked;
}

export function demoNetworkGuardActive() {
  return demoWritesBlocked;
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PARTNER_TERMS_GATE_WRITES = ['/v1/portal/pharmacy/partner-terms/gate/', '/v1/portal/pharmacy/onboarding/terms'];
const DEMO_OPENED_WRITE = '/v1/portal/go-live-checklist/demo-opened';

export function assertNotDemoWrite(method: string, path: string) {
  if (!demoWritesBlocked) return;
  const verb = method.toUpperCase();
  if (READ_METHODS.has(verb)) return;
  if (path.startsWith('/v1/auth/')) return;
  // The Partner Terms login gate is a real obligation, not demo data: holding it and signing go through.
  if (PARTNER_TERMS_GATE_WRITES.some(prefix => path.startsWith(prefix))) return;
  // Exactly this path: it carries no demo data, only "someone opened the demo".
  if (path === DEMO_OPENED_WRITE) return;
  throw new DemoModeWriteError(verb, path);
}
