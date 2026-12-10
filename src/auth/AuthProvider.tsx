import {
  browserSessionPersistence,
  getMultiFactorResolver,
  inMemoryPersistence,
  multiFactor,
  onIdTokenChanged,
  reload,
  sendEmailVerification,
  setPersistence,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut,
  TotpMultiFactorGenerator,
  type MultiFactorError,
  type MultiFactorResolver,
  type TotpSecret,
  type User,
} from 'firebase/auth';
import { FirebaseError } from 'firebase/app';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  continueAuthenticatedSession,
  ApiRequestError,
  completePharmsmartSetup,
  createAuthenticatedSession,
  redeemPharmsmartLogin,
  deleteAuthenticatedSession,
  getAuthenticatedSession,
  getStaffAccessibilityPreferences,
  notifyStaffMfaEnrolled,
  requestStaffPasswordReset,
  setApiCsrfToken,
  setApiSecurityTokenProvider,
  updateOwnJobRole,
  updateStaffAccessibilityPreferences,
} from '../shared/api';
import type { AuthenticatedSession } from '../shared/contracts';
import { configureAccessibilitySync, saveAccessibilityPreferences } from '../accessibility/preferences';
import { hydrateWorkspaceTourFromPreferences, mergeStaffPreferences, rememberStaffPreferenceExtras } from '../training/workspaceTourPreferences';
import { firebaseConfiguration, mfaRequired, readAppCheckToken, requireFirebaseAuth, serverSessionAuth } from './firebase';
import { AuthContext, type AuthContextValue } from './AuthContext';
import type { AuthState, AuthenticatedStaff, StaffRole } from './types';
import { isLocalPortalPreview, localPreviewStaff } from '../dev/localPortalPreview';
import { pharmsmartLoginQuery, pharmsmartRedeemNext } from './pharmsmart-login';
import { staffJobRole, type StaffJobRole } from './jobRole';
import { holdMessageFromDetails, pharmacyAccountStateFromCode } from '../onboarding/branchOnboarding';
import type { OnboardingHoldMessage, PharmsmartLoginResult } from '../shared/api';
import { appPathPrefix, isCurrentSurfacePath, surfacePath } from './surface-path';

const IDLE_LIMIT_MS = 15 * 60 * 1000;
const ABSOLUTE_LIMIT_MS = 8 * 60 * 60 * 1000;
const WARNING_WINDOW_MS = 2 * 60 * 1000;
const appSurface = import.meta.env.VITE_APP_SURFACE as 'pharmacy' | 'admin' | undefined;

function friendlyAuthError(error: unknown): string {
  if (!(error instanceof FirebaseError)) return error instanceof Error ? error.message : 'Authentication is unavailable.';
  const messages: Record<string, string> = {
    'auth/invalid-credential': 'Email or password not recognised.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/user-disabled': 'This staff account has been disabled. Contact an HHH administrator.',
    'auth/code-expired': 'That verification code has expired. Request a new code.',
    'auth/invalid-verification-code': 'That verification code is not valid.',
    'auth/requires-recent-login': 'Please sign in again before changing security settings.',
  };
  return messages[error.code] || error.message;
}

/** A pharmacy HHH suspended or put on hold: the sign-in page shows its status instead. */
function refusedAccountState(error: unknown) {
  return pharmacyAccountStateFromCode(error instanceof ApiRequestError ? error.code : null);
}

/**
 * A sign-in (or any call) refused because the branch is on hold carries the message for
 * its reason (`details: { hold }`). It goes in `accountHold`, so a password sign-in, a
 * PharmSmart setup and a session ended mid-use all show the same hold page.
 */
function refusedSignIn(error: unknown): Pick<AuthState, 'accountState' | 'accountHold'> {
  const accountState = refusedAccountState(error);
  return {
    accountState,
    accountHold: accountState === 'on_hold'
      ? holdMessageFromDetails<OnboardingHoldMessage>(error instanceof ApiRequestError ? error.rawDetails : null)
      : null,
  };
}

function hasTotp(user: User) {
  return multiFactor(user).enrolledFactors.some(factor => factor.factorId === TotpMultiFactorGenerator.FACTOR_ID);
}

async function staffFromUser(user: User): Promise<AuthenticatedStaff> {
  const token = await user.getIdTokenResult(true);
  const role = token.claims.role;
  if (role !== 'hhh_admin' && role !== 'pharmacy_staff') throw new Error('This account does not have an HHH staff role. Ask an administrator to assign access.');
  const organisationId = typeof token.claims.organisationId === 'string' ? token.claims.organisationId : undefined;
  if (role === 'pharmacy_staff' && !organisationId) throw new Error('This pharmacy staff account is not assigned to an organisation.');
  return {
    uid: user.uid,
    email: user.email || '',
    name: user.displayName || user.email?.split('@')[0] || 'Staff user',
    role: role as StaffRole,
    organisationId,
    emailVerified: user.emailVerified,
    mfaEnrolled: hasTotp(user),
  };
}

function staffFromSession(session: AuthenticatedSession): AuthenticatedStaff {
  return {
    uid: session.uid,
    email: session.email,
    name: session.displayName,
    jobRole: staffJobRole(session.jobRole),
    role: session.role,
    organisationId: session.organisationId ?? undefined,
    emailVerified: true,
    mfaEnrolled: true,
    surface: session.surface,
    idleExpiresAt: session.idleExpiresAt,
    absoluteExpiresAt: session.absoluteExpiresAt,
  };
}

function redirectToLogin(includeReturnTarget: boolean) {
  if (isCurrentSurfacePath('/login')) return;
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const loginPath = appPathPrefix ? '/login' : surfacePath('/login');
  window.location.assign(includeReturnTarget ? `${loginPath}?returnTo=${encodeURIComponent(returnTo)}` : loginPath);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => isLocalPortalPreview
    ? { phase: 'authenticated', staff: localPreviewStaff, error: null, notice: null }
    : firebaseConfiguration.configured
      ? { phase: 'loading', staff: null, error: null, notice: null }
      : { phase: 'unconfigured', staff: null, error: null, notice: null });
  const mfaResolver = useRef<MultiFactorResolver | null>(null);
  const totpSecret = useRef<TotpSecret | null>(null);
  const sessionNotice = useRef<string | null>(null);
  const lastActivity = useRef(Date.now());
  const absoluteExpiry = useRef<number | null>(null);
  const authChannel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (isLocalPortalPreview) {
      setApiSecurityTokenProvider(null);
      return;
    }
    setApiSecurityTokenProvider(async () => {
      if (!firebaseConfiguration.configured) return {};
      const appCheckToken = await readAppCheckToken();
      const headers: Record<string, string> = {
        ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
        ...(import.meta.env.DEV && appSurface ? { 'X-HHH-Surface': appSurface } : {}),
      };
      if (!serverSessionAuth) {
        const user = requireFirebaseAuth().currentUser;
        if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
      }
      return headers;
    });
    return () => setApiSecurityTokenProvider(null);
  }, []);

  const setAuthenticatedSession = useCallback((session: AuthenticatedSession) => {
    if (isCurrentSurfacePath('/login')) {
      const candidate = new URLSearchParams(window.location.search).get('returnTo') ?? '/';
      let decoded = '';
      try { decoded = decodeURIComponent(decodeURIComponent(candidate)); } catch { decoded = '//'; }
      const hasControlCharacter = [...decoded].some(character => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127);
      const safe = candidate.startsWith('/') && !decoded.startsWith('//') && !decoded.includes('\\') && !hasControlCharacter ? candidate : '/';
      if (window.location.pathname === '/login') {
        const workspace = `/${session.surface}`;
        const destination = safe === workspace || safe.startsWith(`${workspace}/`) ? safe : workspace;
        window.location.replace(destination);
        return;
      }
      window.location.replace(safe);
      return;
    }
    setApiCsrfToken(session.csrfToken);
    setState({ phase: 'authenticated', staff: staffFromSession(session), error: null, notice: null, sessionWarning: false });
  }, []);

  const establishServerSession = useCallback(async (user: User) => {
    const idToken = await user.getIdToken(true);
    const session = await createAuthenticatedSession(idToken);
    await signOut(requireFirebaseAuth());
    setAuthenticatedSession(session);
  }, [setAuthenticatedSession]);

  const finishFirebaseSignIn = useCallback(async (user: User) => {
    const staff = await staffFromUser(user);
    if (!user.emailVerified) {
      setState({ phase: 'email-unverified', staff, error: null, notice: null });
      return;
    }
    if (mfaRequired && !staff.mfaEnrolled) {
      setState({ phase: 'mfa-enrollment', staff, error: null, notice: null });
      return;
    }
    if (serverSessionAuth) {
      await establishServerSession(user);
      return;
    }
    const token = await user.getIdTokenResult();
    absoluteExpiry.current = Number(token.claims.auth_time || Math.floor(Date.now() / 1000)) * 1000 + ABSOLUTE_LIMIT_MS;
    lastActivity.current = Date.now();
    setState({ phase: 'authenticated', staff, error: null, notice: null });
  }, [establishServerSession]);

  const signOutStaff = useCallback(async (reason?: string) => {
    if (isLocalPortalPreview) {
      window.location.assign(window.location.pathname + window.location.search);
      return;
    }
    if (!firebaseConfiguration.configured) return;
    sessionNotice.current = reason || 'You have signed out.';
    mfaResolver.current = null;
    totpSecret.current = null;
    if (serverSessionAuth) {
      try { await deleteAuthenticatedSession(); }
      catch { /* local state still fails closed */ }
      setApiCsrfToken(null);
      authChannel.current?.postMessage({ type: 'signed-out', reason: sessionNotice.current });
    }
    await signOut(requireFirebaseAuth()).catch(() => undefined);
    setState({ phase: 'anonymous', staff: null, error: null, notice: sessionNotice.current });
    sessionNotice.current = null;
    if (serverSessionAuth) redirectToLogin(false);
  }, []);

  useEffect(() => {
    if (isLocalPortalPreview || !firebaseConfiguration.configured) return;
    const auth = requireFirebaseAuth();
    void setPersistence(auth, serverSessionAuth ? inMemoryPersistence : browserSessionPersistence);
    if (serverSessionAuth) {
      // A PharmSmart link wins over a session this browser already has (an admin or another
      // pharmacy, often from another tab): end that session first, then the login screen
      // redeems the link. Otherwise the old session would open and the link would be ignored.
      if (pharmsmartLoginQuery(window.location.search).hasToken) {
        void getAuthenticatedSession()
          .then(() => deleteAuthenticatedSession())
          .catch(() => undefined)
          .finally(() => {
            setApiCsrfToken(null);
            authChannel.current?.postMessage({ type: 'signed-out', reason: 'You signed in through PharmSmart in another tab.' });
            setState({ phase: 'anonymous', staff: null, error: null, notice: null });
          });
        return;
      }
      void getAuthenticatedSession()
        .then(setAuthenticatedSession)
        .catch(() => setState({ phase: 'anonymous', staff: null, error: null, notice: null }));
      return;
    }
    return onIdTokenChanged(auth, async user => {
      if (!user) {
        absoluteExpiry.current = null;
        setState({ phase: 'anonymous', staff: null, error: null, notice: sessionNotice.current });
        sessionNotice.current = null;
        return;
      }
      try { await finishFirebaseSignIn(user); }
      catch (error) { setState({ phase: 'error', staff: null, error: friendlyAuthError(error), notice: null, ...refusedSignIn(error) }); }
    });
  }, [finishFirebaseSignIn, setAuthenticatedSession]);

  useEffect(() => {
    if (!serverSessionAuth || isLocalPortalPreview || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('hhh-auth');
    authChannel.current = channel;
    channel.onmessage = event => {
      if (event.data?.type === 'signed-out') {
        setApiCsrfToken(null);
        setState({ phase: 'anonymous', staff: null, error: null, notice: event.data.reason || 'Your session ended in another tab.' });
        redirectToLogin(false);
      }
    };
    const sessionEnded = (event: Event) => {
      const detail = (event as CustomEvent<{ code?: string; details?: unknown }>).detail;
      const code = detail?.code;
      if (code === 'APP_CHECK_REQUIRED') return;
      const accountState = pharmacyAccountStateFromCode(code);
      const accountHold = accountState === 'on_hold' ? holdMessageFromDetails<OnboardingHoldMessage>(detail?.details) : null;
      const notice = code === 'SESSION_IDLE_EXPIRED'
        ? 'Your session was locked after 15 minutes of inactivity.'
        : 'Your secure session ended. Sign in again to continue.';
      setApiCsrfToken(null);
      setState({ phase: 'anonymous', staff: null, error: null, notice: accountState ? null : notice, accountState, accountHold });
      channel.postMessage({ type: 'signed-out', reason: notice });
      redirectToLogin(true);
    };
    window.addEventListener('hhh:session-ended', sessionEnded);
    return () => {
      window.removeEventListener('hhh:session-ended', sessionEnded);
      channel.close();
      authChannel.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let preferenceSaveTimer: number | null = null;
    let pendingPreferences: Parameters<typeof updateStaffAccessibilityPreferences>[0] | null = null;
    let lastPersistedPreferences = '';
    let saveQueue = Promise.resolve();
    configureAccessibilitySync(null);
    if (isLocalPortalPreview || state.phase !== 'authenticated') return () => { active = false; };
    const flushPreferenceSave = () => {
      if (!active || !pendingPreferences) return;
      const preferences = pendingPreferences;
      const serialised = JSON.stringify(preferences);
      pendingPreferences = null;
      preferenceSaveTimer = null;
      if (serialised === lastPersistedPreferences) return;
      saveQueue = saveQueue.then(() => updateStaffAccessibilityPreferences(preferences)).then(() => { lastPersistedPreferences = serialised; }).catch(error => console.warn('Accessibility preferences could not be synchronised:', error));
    };
    const enableSync = () => {
      if (!active) return;
      configureAccessibilitySync(preferences => {
        pendingPreferences = mergeStaffPreferences(preferences);
        if (preferenceSaveTimer !== null) window.clearTimeout(preferenceSaveTimer);
        preferenceSaveTimer = window.setTimeout(flushPreferenceSave, 900);
      });
    };
    void getStaffAccessibilityPreferences().then(preferences => {
      if (!active) return;
      rememberStaffPreferenceExtras(preferences);
      hydrateWorkspaceTourFromPreferences(preferences.workspaceTourCompleted, false);
      lastPersistedPreferences = JSON.stringify(mergeStaffPreferences(preferences));
      saveAccessibilityPreferences(preferences);
      enableSync();
    }).catch(enableSync);
    return () => {
      active = false;
      if (preferenceSaveTimer !== null) window.clearTimeout(preferenceSaveTimer);
      configureAccessibilitySync(null);
    };
  }, [state.phase]);

  useEffect(() => {
    if (isLocalPortalPreview || state.phase !== 'authenticated') return;
    if (serverSessionAuth) {
      let activitySyncAt = 0;
      let activitySyncPending = false;
      const recordAttendedActivity = () => {
        const now = Date.now();
        if (activitySyncPending || now - activitySyncAt < 60_000) return;
        activitySyncPending = true;
        void continueAuthenticatedSession()
          .then(session => { activitySyncAt = Date.now(); setAuthenticatedSession(session); })
          .catch(() => undefined)
          .finally(() => { activitySyncPending = false; });
      };
      const attendedEvents: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart'];
      attendedEvents.forEach(event => window.addEventListener(event, recordAttendedActivity, { passive: true }));
      const timer = window.setInterval(() => {
        const idleAt = Date.parse(state.staff?.idleExpiresAt ?? '');
        const absoluteAt = Date.parse(state.staff?.absoluteExpiresAt ?? '');
        const now = Date.now();
        if (Number.isFinite(absoluteAt) && now >= absoluteAt) void signOutStaff('Your eight-hour session ended. Sign in again to continue.');
        else if (Number.isFinite(idleAt) && now >= idleAt) void signOutStaff('Your session was locked after 15 minutes of inactivity.');
        else if (Number.isFinite(idleAt)) setState(current => current.phase === 'authenticated' ? { ...current, sessionWarning: idleAt - now <= WARNING_WINDOW_MS } : current);
      }, 10_000);
      return () => {
        attendedEvents.forEach(event => window.removeEventListener(event, recordAttendedActivity));
        window.clearInterval(timer);
      };
    }
    const recordActivity = () => { lastActivity.current = Date.now(); };
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'focus'];
    events.forEach(event => window.addEventListener(event, recordActivity, { passive: true }));
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (absoluteExpiry.current && now >= absoluteExpiry.current) void signOutStaff('Your eight-hour session ended. Sign in again to continue.');
      else if (now - lastActivity.current >= IDLE_LIMIT_MS) void signOutStaff('Your session was locked after 15 minutes of inactivity.');
    }, 30_000);
    return () => {
      events.forEach(event => window.removeEventListener(event, recordActivity));
      window.clearInterval(timer);
    };
  }, [setAuthenticatedSession, signOutStaff, state.phase, state.staff?.absoluteExpiresAt, state.staff?.idleExpiresAt]);

  const continueSession = useCallback(async () => {
    if (!serverSessionAuth) { lastActivity.current = Date.now(); return; }
    setAuthenticatedSession(await continueAuthenticatedSession());
  }, [setAuthenticatedSession]);

  const signInStaff = useCallback(async (email: string, password: string) => {
    setState(current => ({ ...current, phase: 'loading', error: null, notice: null, accountState: null, accountHold: null }));
    try {
      const credential = await signInWithEmailAndPassword(requireFirebaseAuth(), email.trim(), password);
      if (serverSessionAuth) await finishFirebaseSignIn(credential.user);
    } catch (error) {
      if (error instanceof FirebaseError && error.code === 'auth/multi-factor-auth-required') {
        mfaResolver.current = getMultiFactorResolver(requireFirebaseAuth(), error as MultiFactorError);
        setState({ phase: 'mfa-challenge', staff: null, error: null, notice: null });
        return;
      }
      setState({ phase: 'anonymous', staff: null, error: friendlyAuthError(error), notice: null, ...refusedSignIn(error) });
    }
  }, [finishFirebaseSignIn]);

  const completeMfaChallenge = useCallback(async (code: string) => {
    const resolver = mfaResolver.current;
    const hint = resolver?.hints.find(candidate => candidate.factorId === TotpMultiFactorGenerator.FACTOR_ID);
    if (!resolver || !hint) throw new Error('No TOTP sign-in challenge is active.');
    setState(current => ({ ...current, error: null }));
    try {
      const assertion = TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code.trim());
      const credential = await resolver.resolveSignIn(assertion);
      mfaResolver.current = null;
      if (serverSessionAuth) await finishFirebaseSignIn(credential.user);
    } catch (error) {
      setState(current => ({ ...current, error: friendlyAuthError(error) }));
      throw error;
    }
  }, [finishFirebaseSignIn]);

  const beginTotpEnrollment = useCallback(async () => {
    const user = requireFirebaseAuth().currentUser;
    if (!user) throw new Error('Sign in before enrolling an authenticator.');
    const session = await multiFactor(user).getSession();
    const secret = await TotpMultiFactorGenerator.generateSecret(session);
    totpSecret.current = secret;
    return { secretKey: secret.secretKey, qrCodeUrl: secret.generateQrCodeUrl(user.email || user.uid, 'Holistic Health Hub') };
  }, []);

  const completeTotpEnrollment = useCallback(async (code: string) => {
    const user = requireFirebaseAuth().currentUser;
    if (!user || !totpSecret.current) throw new Error('Start authenticator enrolment first.');
    const assertion = TotpMultiFactorGenerator.assertionForEnrollment(totpSecret.current, code.trim());
    await multiFactor(user).enroll(assertion, 'HHH staff authenticator');
    totpSecret.current = null;
    try {
      const idToken = await user.getIdToken(true);
      await notifyStaffMfaEnrolled(idToken);
    } catch {
      /* Enrolment succeeded even if the confirmation email could not be queued. */
    }
    await signOut(requireFirebaseAuth());
    setState({ phase: 'anonymous', staff: null, error: null, notice: 'Authenticator enrolled. Sign in again with your password and six-digit code.' });
  }, []);

  const resendVerification = useCallback(async () => {
    const user = requireFirebaseAuth().currentUser;
    if (!user) throw new Error('Sign in before requesting verification.');
    await sendEmailVerification(user);
  }, []);

  const refreshVerification = useCallback(async () => {
    const user = requireFirebaseAuth().currentUser;
    if (!user) throw new Error('Sign in before checking verification.');
    await reload(user);
    await user.getIdToken(true);
    await finishFirebaseSignIn(user);
  }, [finishFirebaseSignIn]);

  const sendPasswordReset = useCallback(async (email: string) => {
    if (isLocalPortalPreview) return;
    await requestStaffPasswordReset(email);
  }, []);

  const pharmsmartFailure = (error: unknown) => {
    const known = error instanceof ApiRequestError && [
      'PHARMSMART_TOKEN_EXPIRED',
      'PHARMSMART_TOKEN_REJECTED',
      'PHARMSMART_UNAVAILABLE',
      'PHARMACY_NOT_LINKED',
      'PHARMACY_LOGIN_UNAVAILABLE',
      'PHARMSMART_SETUP_INCOMPLETE',
      'PHARMSMART_KEY_CONFLICT',
      'PHARMSMART_OTHER_PHARMACY',
      'EMAIL_IN_USE',
      'ACCOUNT_DISABLED',
      'PHARMACY_SUSPENDED',
      'PHARMACY_ON_HOLD',
      'PHARMACY_OFFBOARDED',
      'EMAIL_NOT_VERIFIED',
      'ACCOUNT_INACTIVE',
    ].includes(error.code);
    return known && error instanceof ApiRequestError
      ? error.message
      : 'This PharmSmart link could not be used. Sign in with the pharmacy\'s Holistic Health Hub account.';
  };

  const openPharmsmartSession = useCallback(async (customToken: string) => {
    const credential = await signInWithCustomToken(requireFirebaseAuth(), customToken);
    // Do not send this person through authenticator enrolment. PharmSmart already did 2FA.
    await establishServerSession(credential.user);
  }, [establishServerSession]);

  const signInWithPharmsmart = useCallback(async (token: string) => {
    setState(current => ({ ...current, phase: 'loading', error: null, notice: 'Checking your PharmSmart sign-in.', pharmsmartSetup: null, pharmsmartWelcome: null, accountState: null, accountHold: null }));
    try {
      const result = await redeemPharmsmartLogin(token);
      const next = pharmsmartRedeemNext(result);
      if (next.action === 'welcome') {
        await signOut(requireFirebaseAuth()).catch(() => undefined);
        setState({ phase: 'anonymous', staff: null, error: null, notice: null, pharmsmartSetup: null, pharmsmartWelcome: next.welcome });
        return;
      }
      if (next.action === 'setup') {
        if (result.status !== 'setup') throw new Error('This PharmSmart link could not be used.');
        setState({ phase: 'anonymous', staff: null, error: null, notice: null, pharmsmartSetup: result, pharmsmartWelcome: null });
        return;
      }
      await openPharmsmartSession(next.customToken);
    } catch (error) {
      await signOut(requireFirebaseAuth()).catch(() => undefined);
      setState({ phase: 'anonymous', staff: null, error: pharmsmartFailure(error), notice: null, pharmsmartSetup: null, ...refusedSignIn(error) });
    }
  }, [openPharmsmartSession]);

  // One handler for both setup steps' answers: a code to enter, a hold page, or the session.
  const takePharmsmartSetupResult = useCallback(async (
    request: () => Promise<PharmsmartLoginResult>,
    person: { email: string; firstName: string; lastName: string; jobRole?: StaffJobRole } | null,
  ) => {
    try {
      const result = await request();
      if (result.status === 'verify') {
        setState(current => ({
          ...current,
          phase: 'anonymous',
          error: null,
          notice: null,
          pharmsmartSetup: current.pharmsmartSetup
            ? { ...current.pharmsmartSetup, codeTicket: result.codeTicket, person: person ?? current.pharmsmartSetup.person ?? null }
            : current.pharmsmartSetup,
        }));
        return;
      }
      const next = pharmsmartRedeemNext(result);
      if (next.action === 'welcome') {
        // An activated branch on hold gets its hold page here instead of a session.
        await signOut(requireFirebaseAuth()).catch(() => undefined);
        setState({ phase: 'anonymous', staff: null, error: null, notice: null, pharmsmartSetup: null, pharmsmartWelcome: next.welcome });
        return;
      }
      if (result.status !== 'ready') {
        setState(current => ({ ...current, phase: 'anonymous', error: 'Add the missing sign-in details.', notice: null }));
        return;
      }
      await openPharmsmartSession(result.customToken);
    } catch (error) {
      await signOut(requireFirebaseAuth()).catch(() => undefined);
      setState(current => ({
        ...current,
        phase: 'anonymous',
        staff: null,
        error: pharmsmartFailure(error),
        notice: null,
        // On hold: the hold page replaces the setup form. Any other failure keeps the form to correct.
        ...(refusedAccountState(error) === 'on_hold' ? { pharmsmartSetup: null } : {}),
        ...refusedSignIn(error),
      }));
    }
  }, [openPharmsmartSession]);

  const finishPharmsmartSetup = useCallback(async (input: { email: string; firstName: string; lastName: string; jobRole?: StaffJobRole }) => {
    const ticket = state.pharmsmartSetup?.ticket;
    if (!ticket) throw new Error('This PharmSmart sign-in has expired. Open the link from PharmSmart again.');
    setState(current => ({ ...current, phase: 'loading', error: null, notice: 'Sending a code to your email.' }));
    await takePharmsmartSetupResult(() => completePharmsmartSetup({ ticket, ...input }), input);
  }, [state.pharmsmartSetup?.ticket, takePharmsmartSetupResult]);

  const confirmPharmsmartEmailCode = useCallback(async (code: string) => {
    const codeTicket = state.pharmsmartSetup?.codeTicket;
    if (!codeTicket) throw new Error('Send a code to your email first.');
    setState(current => ({ ...current, phase: 'loading', error: null, notice: 'Opening your pharmacy workspace from PharmSmart.' }));
    await takePharmsmartSetupResult(() => completePharmsmartSetup({ codeTicket, code: code.replace(/\s+/g, '') }), null);
  }, [state.pharmsmartSetup?.codeTicket, takePharmsmartSetupResult]);

  const changePharmsmartEmail = useCallback(() => {
    setState(current => ({
      ...current,
      error: null,
      notice: null,
      pharmsmartSetup: current.pharmsmartSetup ? { ...current.pharmsmartSetup, codeTicket: null } : current.pharmsmartSetup,
    }));
  }, []);

  const changeOwnJobRole = useCallback(async (jobRole: StaffJobRole) => {
    if (!isLocalPortalPreview) await updateOwnJobRole(jobRole);
    setState(current => (current.staff ? { ...current, staff: { ...current.staff, jobRole } } : current));
  }, []);

  const clearPharmsmartSetup = useCallback(() => {
    setState(current => ({ ...current, pharmsmartSetup: null, pharmsmartWelcome: null, error: null, notice: null, accountState: null }));
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    state, signIn: signInStaff, signInWithPharmsmart, completePharmsmartSetup: finishPharmsmartSetup, changeOwnJobRole, confirmPharmsmartEmailCode, changePharmsmartEmail, clearPharmsmartSetup, signOutStaff, continueSession, sendPasswordReset, resendVerification,
    refreshVerification, beginTotpEnrollment, completeTotpEnrollment, completeMfaChallenge,
  }), [beginTotpEnrollment, changeOwnJobRole, changePharmsmartEmail, clearPharmsmartSetup, confirmPharmsmartEmailCode, completeMfaChallenge, completeTotpEnrollment, continueSession, finishPharmsmartSetup, refreshVerification, resendVerification, sendPasswordReset, signInStaff, signInWithPharmsmart, signOutStaff, state]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
