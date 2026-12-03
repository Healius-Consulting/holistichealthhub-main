import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { ensureAppCheck, readAppCheckToken } from './appCheck';

const options: FirebaseOptions = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};
const appCheckSiteKey = import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY as string | undefined;

const missingKeys = [
  ['VITE_FIREBASE_API_KEY', options.apiKey],
  ['VITE_FIREBASE_AUTH_DOMAIN', options.authDomain],
  ['VITE_FIREBASE_PROJECT_ID', options.projectId],
  ['VITE_FIREBASE_APP_ID', options.appId],
  ...(!import.meta.env.DEV ? [['VITE_FIREBASE_APP_CHECK_SITE_KEY', appCheckSiteKey]] : []),
].filter(([, value]) => !value).map(([key]) => key as string);

export const firebaseConfiguration = {
  configured: missingKeys.length === 0,
  missingKeys,
};

// The client asks for TOTP in cookie mode (and when VITE_REQUIRE_MFA=true). The
// server does not read an env var for this: it always enforces a TOTP second factor
// at session creation (session.service.ts) for password sign-ins, which covers every
// admin. PharmSmart SSO is the exception, because PharmSmart ran its own second factor.
export const serverSessionAuth = import.meta.env.VITE_AUTH_MODE === 'cookie' || (!import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE !== 'bearer');
export const mfaRequired = import.meta.env.VITE_REQUIRE_MFA === 'true' || serverSessionAuth;

let app: FirebaseApp | null = null;
let auth: Auth | null = null;

if (firebaseConfiguration.configured) {
  app = getApps().length ? getApp() : initializeApp(options);
  auth = getAuth(app);
  ensureAppCheck(app);
}

export function requireFirebaseAuth(): Auth {
  if (!auth) throw new Error(`Firebase is not configured. Missing: ${missingKeys.join(', ')}`);
  return auth;
}

export { readAppCheckToken };
