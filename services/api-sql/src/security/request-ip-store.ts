import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { ipHash } from './session-utils.js';

/**
 * The hashed client IP for the request being handled (Privacy Notice: every audit
 * entry carries it). Set once per request by `requestIpStore`; read by the audit
 * writer, so callers do not have to thread it through. Only the HMAC is held,
 * never the address itself.
 */
const store = new AsyncLocalStorage<{ ipHash: string | null }>();

export function requestIpStore(req: Request, _res: Response, next: NextFunction) {
  let hashed: string | null = null;
  try {
    hashed = ipHash(req);
  } catch {
    hashed = null;
  }
  store.run({ ipHash: hashed }, next);
}

/** The current request's hashed IP, or null outside a request (workers, scripts). */
export function currentRequestIpHash(): string | null {
  return store.getStore()?.ipHash ?? null;
}

/** Fills `ipHash` from the current request when the caller passed none. */
export function withRequestIpHash<T extends { ipHash?: string | null }>(input: T): T & { ipHash: string | null } {
  return { ...input, ipHash: input.ipHash ?? currentRequestIpHash() };
}
