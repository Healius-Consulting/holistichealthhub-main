import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  destroySupersededSecretVersions,
  secretVersionNumber,
  supersededSecretVersions,
  type SecretVersionClient,
} from './secret-versions.js';

const SECRET = 'projects/hhh/secrets/hhh-curaleaf-org-europe-west2';
const v = (n: number) => `${SECRET}/versions/${n}`;

function fakeClient(versions: Array<{ name: string; state: string | number }>, failOn: string[] = []) {
  const destroyed: string[] = [];
  const client: SecretVersionClient = {
    async listSecretVersions() { return [versions]; },
    async destroySecretVersion({ name }) {
      if (failOn.includes(name)) throw new Error('PERMISSION_DENIED');
      destroyed.push(name);
      return [{}];
    },
  };
  return { client, destroyed };
}

test('reads the version number from a version name', () => {
  assert.equal(secretVersionNumber(v(12)), 12);
  assert.equal(secretVersionNumber(`${SECRET}/versions/latest`), null);
  assert.equal(secretVersionNumber(undefined), null);
});

test('a new key replaces every older version that is still enabled or disabled', () => {
  assert.deepEqual(supersededSecretVersions(v(4), [
    { name: v(4), state: 'ENABLED' },
    { name: v(3), state: 'ENABLED' },
    { name: v(2), state: 'DISABLED' },
    { name: v(1), state: 'DESTROYED' },
  ]), [v(3), v(2)]);
});

test('a key another admin saved just after ours is newer and is never touched', () => {
  assert.deepEqual(supersededSecretVersions(v(5), [
    { name: v(6), state: 'ENABLED' },
    { name: v(5), state: 'ENABLED' },
    { name: v(4), state: 'ENABLED' },
  ]), [v(4)]);
});

test('the numeric DESTROYED state is skipped as well as the name', () => {
  assert.deepEqual(supersededSecretVersions(v(3), [
    { name: v(2), state: 3 },
    { name: v(1), state: 1 },
  ]), [v(1)]);
});

test('the first key on a new secret has nothing to replace', () => {
  assert.deepEqual(supersededSecretVersions(v(1), [{ name: v(1), state: 'ENABLED' }]), []);
});

test('saving a key destroys the old versions and keeps the new one', async () => {
  const { client, destroyed } = fakeClient([
    { name: v(3), state: 'ENABLED' },
    { name: v(2), state: 'ENABLED' },
    { name: v(1), state: 'DESTROYED' },
  ]);
  const result = await destroySupersededSecretVersions(client, SECRET, v(3));
  assert.deepEqual(destroyed, [v(2)]);
  assert.deepEqual(result, { destroyed: [v(2)], failed: [] });
});

test('a failed destroy does not throw, and the other old versions still go', async () => {
  const { client, destroyed } = fakeClient([
    { name: v(3), state: 'ENABLED' },
    { name: v(2), state: 'ENABLED' },
    { name: v(1), state: 'ENABLED' },
  ], [v(2)]);
  const result = await destroySupersededSecretVersions(client, SECRET, v(3));
  assert.deepEqual(destroyed, [v(1)]);
  assert.deepEqual(result.failed, [v(2)]);
});

test('a failed listing leaves everything in place without throwing', async () => {
  const client: SecretVersionClient = {
    async listSecretVersions() { throw new Error('UNAVAILABLE'); },
    async destroySecretVersion() { throw new Error('must not be called'); },
  };
  assert.deepEqual(await destroySupersededSecretVersions(client, SECRET, v(2)), { destroyed: [], failed: [] });
});

test('without the new version name nothing is destroyed', async () => {
  const { client, destroyed } = fakeClient([{ name: v(1), state: 'ENABLED' }]);
  await destroySupersededSecretVersions(client, SECRET, undefined);
  assert.deepEqual(destroyed, []);
});

test('every Curaleaf and Worldpay credential write destroys the versions it replaces', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const file of ['curaleaf.service.ts', 'worldpay.service.ts']) {
    const source = readFileSync(join(here, file), 'utf8');
    const writes = source.split('secretClient.addSecretVersion(').slice(1);
    assert.ok(writes.length > 0, file);
    for (const [index, after] of writes.entries()) {
      // The clean-up must follow the write directly, before anything else returns.
      const next = after.slice(0, after.search(/\n\s*(return|\}\s*catch)/));
      assert.match(next, /destroySupersededSecretVersions\(secretClient, resourceName, added\.name\)/, `${file} write ${index + 1}`);
    }
  }
});
