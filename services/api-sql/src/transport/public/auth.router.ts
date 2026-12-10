import { STAFF_JOB_ROLES } from '../../domain/identity/job-role.js';
import { sendEmailNow } from '../../application/workers/deliver-messages.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { fetchPharmsmartPharmacyInfo } from '../../application/identity/pharmsmart-pharmacy-client.js';
import { PharmsmartSsoService } from '../../application/identity/pharmsmart-sso.service.js';
import { SessionService } from '../../application/identity/session.service.js';
import { firstPartyPasswordResetLink, portalAppOrigin } from '../../application/identity/password-reset-link.js';
import { hasEnrolledTotp } from '../../application/identity/staff-activation.js';
import { dispatchEmailEvent } from '../../application/notifications/email-dispatch.js';
import { auth } from '../../bootstrap/firebase.js';
import { config } from '../../bootstrap/config.js';
import { HttpError } from '../../domain/common/errors.js';
import { cookieOptions, csrfCookieName, issueCsrf, requireCsrf } from '../../security/csrf.js';
import { publicPharmsmartLoginLimiter } from '../../security/public-limits.js';
import { ipHash } from '../../security/session-utils.js';
import type { ProtectedSurface } from '../../security/request-context.js';
import { requireStaff, sessionCookieName } from '../../security/require-staff.js';
import { assertTenantScope } from '../../security/request-context.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlNotificationRepository } from '../../repositories/sql/notification.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { SqlIntegrationRepository } from '../../repositories/sql/integration.sql.js';
import { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { toPortalOrganisation } from '../portal/pharmacy-contracts.js';
import { sqlClickupHooks } from '../../application/clickup/clickup-hooks.js';
import { sqlHoldMessages } from '../../application/pharmacy-onboarding/hold-message.js';
import { owesSignature, partnerTermsState } from '../../application/pharmacy-onboarding/partner-terms.service.js';
import { branchAcceptances } from '../../application/pharmacy-onboarding/branch-onboarding.js';
import { SqlPartnerTermsRepository } from '../../repositories/sql/partner-terms.sql.js';
import { SqlPlatformContentRepository } from '../../repositories/sql/worldpay-application.sql.js';
import { SqlPharmsmartChangesRepository } from '../../repositories/sql/pharmsmart-changes.sql.js';
import { SqlDirectoryRepository } from '../../repositories/sql/directory.sql.js';
import { PharmsmartChangesService } from '../../application/organisation/pharmsmart-changes.service.js';
import { releaseHoldOnLogout } from '../portal/partner-terms.router.js';

const sessionInputSchema = z.object({
  idToken: z.string().min(100).max(20_000),
});

const passwordResetSchema = z.object({
  email: z.email().transform(value => value.toLowerCase()),
}).strict();

const pharmsmartLoginSchema = z.object({
  token: z.string().trim().min(16).max(2048),
}).strict();

// PharmSmart no longer sends the person's details: a new person types all three once.
// Step 1: name and email (a code is emailed). Step 2: the code ticket and the code.
const pharmsmartSetupSchema = z.union([
  z.object({
    ticket: z.string().trim().min(20).max(4_000),
    email: z.string().trim().email().max(254),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    jobRole: z.enum(STAFF_JOB_ROLES).optional(),
  }).strict(),
  z.object({
    codeTicket: z.string().trim().min(20).max(4_000),
    code: z.string().trim().regex(/^\d{6}$/),
  }).strict(),
]);

function firebaseAuthErrorCode(error: unknown) {
  if (!error || typeof error !== 'object') return null;
  const candidate = error as { code?: unknown; errorInfo?: { code?: unknown } };
  return typeof candidate.code === 'string'
    ? candidate.code
    : typeof candidate.errorInfo?.code === 'string'
      ? candidate.errorInfo.code
      : null;
}

function bearerToken(request: Request) {
  const header = request.get('authorization') || '';
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

export function createAuthRouter(): Router {
  const router = Router();
  const sessionService = new SessionService();
  const identityRepo = new SqlIdentityRepository();
  const organisationRepo = new SqlOrganisationRepository();
  const integrationRepo = new SqlIntegrationRepository();
  const notificationRepo = new SqlNotificationRepository();
  const onboardingRepo = new SqlPharmacyOnboardingRepository();
  const platformContent = new SqlPlatformContentRepository();
  const partnerTermsRepo = new SqlPartnerTermsRepository();
  const holdMessages = sqlHoldMessages();
  const pharmsmartChanges = new PharmsmartChangesService({
    changes: new SqlPharmsmartChangesRepository(),
    organisations: organisationRepo,
    directory: new SqlDirectoryRepository(),
    audit: input => identityRepo.appendAudit(input),
  });
  const markPharmsmartAccount = async (input: {
    uid: string;
    organisationId: string;
    email: string;
    displayName: string;
    pharmsmartUserKey: string;
  }) => {
    await auth.updateUser(input.uid, {
      displayName: input.displayName,
      // PharmSmart already completed its own second factor. Do not ask again here.
      multiFactor: { enrolledFactors: null },
    });
    await auth.setCustomUserClaims(input.uid, {
      role: 'pharmacy_staff',
      organisationId: input.organisationId,
      pharmsmartSso: true,
    });
    await identityRepo.upsertPharmsmartStaffUser({
      uid: input.uid,
      organisationId: input.organisationId,
      email: input.email,
      displayName: input.displayName,
      role: 'PHARMACY_STAFF',
      status: 'ACTIVE',
      disabled: false,
      pharmsmartUserKey: input.pharmsmartUserKey,
    });
  };
  const pharmsmartSso = new PharmsmartSsoService({
    fetchPharmacyInfo: fetchPharmsmartPharmacyInfo,
    // The key is read on its own: the full organisation selection is at Postgres's field limit.
    listOrganisations: async () => {
      const [organisations, keys] = await Promise.all([organisationRepo.listOrganisations(), organisationRepo.listPharmsmartPharmacyKeys()]);
      return organisations.map(organisation => ({
        ...organisation,
        pharmsmartPharmacyKey: keys.get(String(organisation.id).replace(/-/g, '').toLowerCase()) ?? null,
      }));
    },
    findLatestOnboardingRequest: async gphcNumber => {
      const request = await onboardingRepo.findLatestByGphc(gphcNumber);
      if (!request) return null;
      const terms = await onboardingRepo.findTermsAcceptances(request.id);
      const on = (await partnerTermsState({ content: platformContent, repo: partnerTermsRepo })).on;
      // A request whose application already went (sent while the Terms were off) signs at the login prompt instead.
      const applicationSent = on && terms.length === 0
        ? ((await notificationRepo.listForOnboardingRequest?.(request.id)) ?? []).some(row => row.templateCode === 'curaleaf_new_account_application')
        : false;
      return { ...request, termsAccepted: terms.length > 0, signupTermsRequired: on && !applicationSent };
    },
    termsRequired: async () => (await partnerTermsState({ content: platformContent, repo: partnerTermsRepo })).on,
    sendEmailCode: ({ to, code, idempotencyKey }) => sendEmailNow({
      templateCode: 'pharmacy_sso_email_code',
      to: [to],
      payload: { code },
      attachments: [],
      idempotencyKey,
    }),
    setJobRole: (uid, jobRole) => identityRepo.setStaffJobRole(uid, jobRole),
    findStaffByKey: key => identityRepo.findStaffByPharmsmartUserKey(key),
    findEmailOwner: async email => {
      try {
        const user = await auth.getUserByEmail(email);
        const profile = await identityRepo.findStaffUser(user.uid);
        return profile ? { ...profile, pharmsmartSso: user.customClaims?.pharmsmartSso === true } : 'unlinked';
      } catch (error) {
        if (firebaseAuthErrorCode(error) === 'auth/user-not-found') return null;
        throw error;
      }
    },
    adoptAccount: async (staff, pharmsmartUserKey) => {
      if (!staff.organisationId) {
        throw new HttpError(403, 'This pharmacy sign-in could not be opened.', 'PHARMACY_LOGIN_UNAVAILABLE');
      }
      await markPharmsmartAccount({
        uid: staff.uid,
        organisationId: staff.organisationId,
        email: staff.email,
        displayName: staff.displayName,
        pharmsmartUserKey,
      });
    },
    createAccount: async input => {
      // Only reached once the person typed the code emailed to this address.
      const user = await auth.createUser({
        email: input.email,
        displayName: input.displayName,
        emailVerified: true,
      });
      try {
        await markPharmsmartAccount({ uid: user.uid, ...input });
      } catch (error) {
        // The person key went to another tab's account first: drop this half-made login.
        await auth.deleteUser(user.uid).catch(() => undefined);
        throw error;
      }
      return user.uid;
    },
    linkPharmacyKey: (organisationId, key) => organisationRepo.linkPharmsmartPharmacyKey(organisationId, key),
    recordDetails: (organisationId, details, context) => pharmsmartChanges.recordFromSso(organisationId, details, context),
    createCustomToken: (uid, claims) => auth.createCustomToken(uid, claims),
    audit: input => identityRepo.appendAudit(input),
    setupSecret: config.IP_HASH_SECRET ?? `${config.FIREBASE_PROJECT_ID}:pharmsmart-sso`,
    recordFirstVisit: sqlClickupHooks().firstVisit,
    holdMessage: (reason, branchName) => holdMessages.forReason(reason, branchName),
    branchHoldMessage: branch => holdMessages.forBranch(branch),
    awaitingMessage: branchName => holdMessages.awaiting(branchName),
  });

  // GET /v1/auth/csrf - Issue or refresh CSRF token
  router.get('/auth/csrf', (req: Request, res: Response) => {
    const csrfToken = issueCsrf(req, res);
    res.json({ csrfToken });
  });

  // POST /v1/auth/pharmsmart - Redeem an opaque PharmSmart token.
  // The body is only the token. PharmSmart's pharmacy key (or the GPhC) selects the pharmacy,
  // and its person key selects that person's own account.
  router.post('/auth/pharmsmart', publicPharmsmartLoginLimiter, requireCsrf, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = pharmsmartLoginSchema.parse(req.body);
      const result = await pharmsmartSso.redeem(token, {
        requestId: req.requestId ?? null,
        ipHash: ipHash(req),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/pharmsmart/setup', publicPharmsmartLoginLimiter, requireCsrf, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = pharmsmartSetupSchema.parse(req.body);
      const result = await pharmsmartSso.completeSetup(input, {
        requestId: req.requestId ?? null,
        ipHash: ipHash(req),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/auth/session - Exchange ID token for session cookie
  router.post('/auth/session', requireCsrf, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { idToken } = sessionInputSchema.parse(req.body);
      const requestedSurface = (req.query.__hhh_surface as ProtectedSurface | 'auto') || 'auto';
      const userAgent = req.get('user-agent') || 'unknown';

      const result = await sessionService.createSession({
        idToken,
        requestedSurface,
        userAgent,
      });

      // Set secure HTTP-only session cookie
      res.cookie(sessionCookieName, result.sessionCookie, cookieOptions(true));
      const csrfToken = issueCsrf(req, res);

      res.status(200).json({
        uid: result.uid,
        email: result.email,
        displayName: result.displayName,
        role: result.role.toLowerCase(),
        organisationId: result.organisationId,
        surface: result.surface,
        idleExpiresAt: result.idleExpiresAt,
        absoluteExpiresAt: result.absoluteExpiresAt,
        csrfToken,
      });
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/auth/session - Get current authentication session.
  const getSessionHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.context || req.context.kind === 'public') {
        throw new HttpError(401, 'A valid staff session is required.', 'UNAUTHENTICATED');
      }
      const payload = await sessionService.getSessionPayload(req.context);
      const csrfToken = issueCsrf(req, res);
      res.json({ ...payload, csrfToken });
    } catch (error) {
      next(error);
    }
  };

  // The session, sign-out and activity stay open while a branch is held at the Partner Terms gate.
  router.get('/auth/session', requireStaff('any', { duringTermsGate: true }), getSessionHandler);

  // GET /v1/portal/session - Return the tenant profile contract consumed by
  // the pharmacy shell. The organisation is resolved from the admitted SQL
  // tenant scope, never from a caller-supplied identifier.
  router.get('/portal/session', requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const [payload, staff, organisation, curaleaf] = await Promise.all([
        sessionService.getSessionPayload(scope),
        identityRepo.findStaffUser(scope.uid),
        organisationRepo.findOrganisationById(scope.organisationId),
        integrationRepo.findConnection(scope.organisationId, 'CURALEAF'),
      ]);
      if (!staff || !organisation) {
        throw new HttpError(403, 'The pharmacy account is not fully provisioned.', 'TENANT_REQUIRED');
      }
      const csrfToken = issueCsrf(req, res);
      // The Partner Terms and Privacy Notice this branch still has to sign, for the login gate.
      // No catch: the server refuses everything else while they are owed (terms-gate.ts),
      // so a session that hid the gate would leave the user in a portal that cannot load.
      const partnerTerms = await (async () => {
        const state = await partnerTermsState({ content: platformContent, repo: partnerTermsRepo });
        if (!state.on || !state.document || !state.privacy) return null;
        const acceptances = await branchAcceptances(onboardingRepo, organisation);
        return owesSignature(state, organisation, acceptances)
          ? {
            documentId: state.document.id,
            version: state.document.version,
            privacyDocumentId: state.privacy.id,
            privacyVersion: state.privacy.version,
          }
          : null;
      })();
      res.status(200).json({
        ...payload,
        csrfToken,
        pharmacyId: scope.organisationId,
        partnerTerms,
        profile: {
          uid: staff.uid,
          organisationId: staff.organisationId,
          email: staff.email,
          displayName: staff.displayName,
          role: staff.role.toLowerCase(),
          status: staff.status.toLowerCase(),
          disabled: staff.disabled,
        },
        organisation: toPortalOrganisation(organisation, { curaleafPharmacyCode: curaleaf?.externalCustomerId }),
      });
    } catch (error) {
      next(error);
    }
  });


  // DELETE /v1/auth/session - Log out and revoke session
  router.delete('/auth/session', requireCsrf, requireStaff('any', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.context && req.context.kind !== 'public') {
        await sessionService.revokeSession(req.context.sessionHash, 'logout');
      }
      // Lets the next colleague into the Partner Terms gate at once, instead of after five minutes.
      if (req.context?.kind === 'tenant') {
        await releaseHoldOnLogout({ content: platformContent, terms: partnerTermsRepo }, req.context.organisationId, req.context.sessionHash);
      }
      res.clearCookie(sessionCookieName, cookieOptions(true, 0));
      res.clearCookie(csrfCookieName, cookieOptions(false, 0));
      res.status(200).json({ status: 'logged_out' });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/auth/activity - Touch and return the complete refreshed session
  router.post('/auth/activity', requireCsrf, requireStaff('any', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.context || req.context.kind === 'public') {
        throw new HttpError(401, 'A valid staff session is required.', 'UNAUTHENTICATED');
      }
      const payload = await sessionService.getSessionPayload(req.context);
      const csrfToken = issueCsrf(req, res);
      res.status(200).json({ ...payload, csrfToken });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/password-reset', requireCsrf, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email } = passwordResetSchema.parse(req.body);
      try {
        const user = await auth.getUserByEmail(email);
        const profile = await identityRepo.findStaffUser(user.uid);
        // A PharmSmart sign-in account has a typed, unchecked email and no password: it opens only from PharmSmart.
        if (profile && !profile.disabled && profile.status !== 'REMOVED' && !profile.pharmsmartUserKey) {
          const firebaseLink = await auth.generatePasswordResetLink(profile.email, {
            url: new URL('/reset-password', portalAppOrigin()).toString(),
            handleCodeInApp: true,
          });
          const actionLink = firstPartyPasswordResetLink(firebaseLink, portalAppOrigin());
          const organisation = profile.organisationId
            ? await organisationRepo.findOrganisationById(profile.organisationId)
            : null;
          await dispatchEmailEvent('staff.password_reset', {
            notificationRepo,
            organisationId: profile.organisationId,
            to: { email: profile.email, displayName: profile.displayName },
            payload: {
              pharmacyName: organisation?.name || 'HHH admin workspace',
              organisationId: organisation?.id || '',
              actionLink,
            },
            keyParts: ['staff-password-reset', profile.uid, Date.now()],
          });
          await identityRepo.appendAudit({
            organisationId: profile.organisationId,
            actorUid: profile.uid,
            actorRole: profile.role,
            event: 'staff.password_reset_queued',
            recordType: 'StaffUser',
            recordId: profile.uid,
            requestId: req.requestId ?? null,
            surface: profile.role === 'HHH_ADMIN' ? 'admin' : 'pharmacy',
          });
        }
      } catch {
        // Always acknowledge so the login form cannot be used to probe staff accounts.
      }
      res.status(200).json({ accepted: true });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(200).json({ accepted: true });
        return;
      }
      next(error);
    }
  });

  router.post('/auth/mfa-enrolled', requireCsrf, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idToken = bearerToken(req);
      if (!idToken) {
        throw new HttpError(401, 'A valid staff session is required.', 'UNAUTHENTICATED');
      }
      let uid = '';
      try {
        uid = (await auth.verifyIdToken(idToken, true)).uid;
      } catch {
        throw new HttpError(401, 'A valid staff session is required.', 'UNAUTHENTICATED');
      }
      let profile = await identityRepo.findStaffUser(uid);
      if (!profile || profile.disabled || (profile.status !== 'INVITED' && profile.status !== 'ACTIVE')) {
        throw new HttpError(401, 'A valid staff session is required.', 'UNAUTHENTICATED');
      }
      const firebaseUser = await auth.getUser(uid);
      if (!hasEnrolledTotp(firebaseUser)) {
        throw new HttpError(403, 'Complete authenticator enrolment before activating this staff account.', 'MFA_TOTP_REQUIRED');
      }
      if (profile.status === 'INVITED') {
        const activated = await identityRepo.activateInvitedStaffUser(uid);
        if (!activated) {
          profile = await identityRepo.findStaffUser(uid);
          if (!profile || profile.disabled || profile.status !== 'ACTIVE') {
            throw new HttpError(409, 'The staff account changed while activation was being completed.', 'ACCOUNT_STATE_CONFLICT');
          }
        } else {
          profile = { ...profile, status: 'ACTIVE' };
        }
      }
      const organisation = profile.organisationId
        ? await organisationRepo.findOrganisationById(profile.organisationId)
        : null;
      await dispatchEmailEvent('staff.2fa_enabled', {
        notificationRepo,
        organisationId: profile.organisationId,
        to: { email: profile.email, displayName: profile.displayName },
        payload: {
          pharmacyName: profile.role === 'HHH_ADMIN'
            ? 'HHH admin workspace'
            : organisation?.name || 'the pharmacy',
          organisationId: organisation?.id || '',
        },
        keyParts: ['pharmacy-2fa-enabled', profile.uid, Date.now()],
      });
      await identityRepo.appendAudit({
        organisationId: profile.organisationId,
        actorUid: profile.uid,
        actorRole: profile.role,
        event: 'staff.mfa_enrolled',
        recordType: 'StaffUser',
        recordId: profile.uid,
        requestId: req.requestId ?? null,
        surface: profile.role === 'HHH_ADMIN' ? 'admin' : 'pharmacy',
      });
      res.status(200).json({ queued: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
