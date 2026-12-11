import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { config } from '../../bootstrap/config.js';

/**
 * A pharmacy's Curaleaf and Worldpay credentials live in one Secret Manager secret
 * each, named by the services as `hhh-curaleaf-…-europe-west2` and
 * `hhh-worldpay-…-europe-west2`. Exit deletes them (Partner Terms 6.3, Curaleaf DPA
 * Sch. 3 §2(d)-(f)).
 */

export type SecretDeleteClient = {
  deleteSecret(request: { name: string }): Promise<unknown>;
};

/** Only ever a pharmacy's own integration secret in this project, never another secret. */
export function isIntegrationSecretResource(name: string, projectId = config.FIREBASE_PROJECT_ID) {
  const prefix = `projects/${projectId}/secrets/`;
  if (!projectId || !name.startsWith(prefix)) return false;
  return /^hhh-(curaleaf|worldpay)-[A-Za-z0-9-]+-europe-west2$/.test(name.slice(prefix.length));
}

/**
 * Deletes the secret and every version in it. A secret already gone counts as done.
 * A name that is not an integration secret is left alone and logged: it was never
 * written by HHH, so deleting it could only do harm, and refusing would hold up the
 * exit run every night. Any other failure throws, so the caller can try again.
 */
export async function deleteIntegrationSecret(
  client: SecretDeleteClient,
  name: string,
  projectId = config.FIREBASE_PROJECT_ID,
): Promise<'deleted' | 'already_gone' | 'skipped'> {
  if (!isIntegrationSecretResource(name, projectId)) {
    console.warn('Exit: a stored credential pointer is not an HHH integration secret, so it was not deleted.', { name });
    return 'skipped';
  }
  try {
    await client.deleteSecret({ name });
    return 'deleted';
  } catch (error) {
    if ((error as { code?: number }).code === 5) return 'already_gone';
    throw error;
  }
}

let liveClient: SecretManagerServiceClient | null = null;

/** The Secret Manager client the nightly exit job uses. */
export function exitSecretClient(): SecretDeleteClient {
  liveClient ??= new SecretManagerServiceClient();
  return liveClient;
}
