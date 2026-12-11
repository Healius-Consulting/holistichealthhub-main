import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteIntegrationSecret, isIntegrationSecretResource, type SecretDeleteClient } from './integration-secrets.js';

const PROJECT = 'hhh26-4ebd2';
const CURALEAF = `projects/${PROJECT}/secrets/hhh-curaleaf-70913a30-71c3-4a41-952e-d532927af58c-europe-west2`;
const WORLDPAY = `projects/${PROJECT}/secrets/hhh-worldpay-70913a30-71c3-4a41-952e-d532927af58c-europe-west2`;

function client(error?: unknown) {
  const deleted: string[] = [];
  const fake: SecretDeleteClient = {
    async deleteSecret({ name }) {
      if (error) throw error;
      deleted.push(name);
      return [{}];
    },
  };
  return { fake, deleted };
}

test('only a pharmacy Curaleaf or Worldpay secret in this project counts', () => {
  assert.equal(isIntegrationSecretResource(CURALEAF, PROJECT), true);
  assert.equal(isIntegrationSecretResource(WORLDPAY, PROJECT), true);
  assert.equal(isIntegrationSecretResource(`projects/${PROJECT}/secrets/hhh-clickup-token-europe-west2`, PROJECT), false);
  assert.equal(isIntegrationSecretResource(`projects/${PROJECT}/secrets/hhh-curaleaf-org-1-us-central1`, PROJECT), false);
  assert.equal(isIntegrationSecretResource(`projects/other-project/secrets/hhh-curaleaf-org-1-europe-west2`, PROJECT), false);
  assert.equal(isIntegrationSecretResource(`${CURALEAF}/versions/1`, PROJECT), false);
  assert.equal(isIntegrationSecretResource('projects/org-1/secrets/hhh-worldpay-revoked', PROJECT), false);
  assert.equal(isIntegrationSecretResource(CURALEAF, ''), false);
});

test('an integration secret is deleted', async () => {
  const { fake, deleted } = client();
  assert.equal(await deleteIntegrationSecret(fake, CURALEAF, PROJECT), 'deleted');
  assert.deepEqual(deleted, [CURALEAF]);
});

test('a secret already gone counts as done', async () => {
  const { fake } = client(Object.assign(new Error('NOT_FOUND'), { code: 5 }));
  assert.equal(await deleteIntegrationSecret(fake, WORLDPAY, PROJECT), 'already_gone');
});

test('any other secret is never deleted, and does not hold up the run', async () => {
  const { fake, deleted } = client();
  assert.equal(await deleteIntegrationSecret(fake, `projects/${PROJECT}/secrets/hhh-clickup-token-europe-west2`, PROJECT), 'skipped');
  assert.deepEqual(deleted, []);
});

test('a Secret Manager outage throws so the exit run retries tomorrow', async () => {
  const { fake } = client(Object.assign(new Error('UNAVAILABLE'), { code: 14 }));
  await assert.rejects(() => deleteIntegrationSecret(fake, CURALEAF, PROJECT), /UNAVAILABLE/);
});
