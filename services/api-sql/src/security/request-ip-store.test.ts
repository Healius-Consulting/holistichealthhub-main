import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { currentRequestIpHash, requestIpStore, withRequestIpHash } from './request-ip-store.js';
import { ipHash } from './session-utils.js';

const request = (ip: string) => ({ ip, socket: { remoteAddress: ip } }) as unknown as Request;
const inRequest = <T>(req: Request, fn: () => Promise<T> | T) => new Promise<T>((resolve, reject) => {
  requestIpStore(req, {} as Response, (() => {
    Promise.resolve().then(fn).then(resolve, reject);
  }) as NextFunction);
});

describe('request IP store', () => {
  it('holds the hashed IP for the request, never the address', async () => {
    const hashed = await inRequest(request('203.0.113.7'), async () => {
      await new Promise(resolve => setTimeout(resolve, 1));
      return currentRequestIpHash();
    });
    assert.equal(hashed, ipHash(request('203.0.113.7')));
    assert.notEqual(hashed, '203.0.113.7');
    assert.match(hashed ?? '', /^[0-9a-f]{64}$/);
  });

  it('keeps concurrent requests apart', async () => {
    const [a, b] = await Promise.all([
      inRequest(request('203.0.113.1'), async () => { await new Promise(resolve => setTimeout(resolve, 5)); return currentRequestIpHash(); }),
      inRequest(request('203.0.113.2'), async () => currentRequestIpHash()),
    ]);
    assert.equal(a, ipHash(request('203.0.113.1')));
    assert.equal(b, ipHash(request('203.0.113.2')));
  });

  it('fills an audit entry from the request unless the caller passed a hash', async () => {
    const filled = await inRequest(request('198.51.100.4'), () => withRequestIpHash<{ event: string; ipHash?: string | null }>({ event: 'x' }));
    assert.equal(filled.ipHash, ipHash(request('198.51.100.4')));
    const kept = await inRequest(request('198.51.100.4'), () => withRequestIpHash<{ event: string; ipHash?: string | null }>({ event: 'x', ipHash: 'caller-hash' }));
    assert.equal(kept.ipHash, 'caller-hash');
  });

  it('leaves the hash empty outside a request', () => {
    assert.equal(currentRequestIpHash(), null);
    assert.equal(withRequestIpHash<{ event: string; ipHash?: string | null }>({ event: 'x' }).ipHash, null);
  });
});
