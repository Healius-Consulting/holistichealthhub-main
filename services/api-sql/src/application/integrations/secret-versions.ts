/**
 * Secret Manager keeps every version of a secret. The API only ever reads
 * `versions/latest`, so once a new key is saved the older versions are dead
 * weight that still hold a working-looking key. These helpers destroy them.
 */

type SecretVersionLike = { name?: string | null; state?: string | number | null };

export type SecretVersionClient = {
  listSecretVersions(request: { parent: string }): Promise<[SecretVersionLike[], ...unknown[]]>;
  destroySecretVersion(request: { name: string }): Promise<unknown>;
};

/** 3 is DESTROYED in the Secret Manager State enum; the client normally returns the name. */
function isDestroyed(state: SecretVersionLike['state']) {
  return state === 'DESTROYED' || state === 3;
}

/** The number at the end of `.../versions/7`, or null when there is none. */
export function secretVersionNumber(name: string | null | undefined): number | null {
  const match = /\/versions\/(\d+)$/.exec(name ?? '');
  return match ? Number(match[1]) : null;
}

/**
 * Every version older than the one just saved that is not destroyed yet.
 * Only older ones: if another admin saved a key a moment after us, theirs is
 * newer and must stay, because it is now `latest`.
 */
export function supersededSecretVersions(newVersionName: string, versions: SecretVersionLike[]): string[] {
  const newNumber = secretVersionNumber(newVersionName);
  if (newNumber === null) return [];
  return versions.flatMap(version => {
    const number = secretVersionNumber(version.name);
    return number !== null && number < newNumber && !isDestroyed(version.state) && version.name
      ? [version.name]
      : [];
  });
}

/**
 * Destroys the versions the new one replaces. Never throws: the new key is
 * already saved and in use, so a failed clean-up must not fail the save. The
 * next successful save sweeps up anything left, because it destroys every
 * older version, not just the one before it.
 */
export async function destroySupersededSecretVersions(
  client: SecretVersionClient,
  resourceName: string,
  newVersionName: string | null | undefined,
) {
  if (!newVersionName) {
    console.warn(`Secret ${resourceName}: the new version has no name, so older versions were left in place.`);
    return { destroyed: [] as string[], failed: [] as string[] };
  }
  let versions: SecretVersionLike[];
  try {
    [versions] = await client.listSecretVersions({ parent: resourceName });
  } catch (error) {
    console.warn(`Secret ${resourceName}: could not list versions to destroy the old key.`, error);
    return { destroyed: [] as string[], failed: [] as string[] };
  }

  const destroyed: string[] = [];
  const failed: string[] = [];
  for (const name of supersededSecretVersions(newVersionName, versions)) {
    try {
      await client.destroySecretVersion({ name });
      destroyed.push(name);
    } catch (error) {
      failed.push(name);
      console.warn(`Secret ${resourceName}: could not destroy old version ${secretVersionNumber(name)}.`, error);
    }
  }
  return { destroyed, failed };
}
