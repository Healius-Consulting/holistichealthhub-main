import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { z } from 'zod';
import { HttpError } from '../domain/common/errors.js';
import { isPermittedWebOrigin } from '../security/origins.js';
import { requireAppCheck } from '../security/app-check.js';
import { requestIpStore } from '../security/request-ip-store.js';
import { createAuthRouter } from '../transport/public/auth.router.js';
import { createDirectoryRouter } from '../transport/public/directory.router.js';
import { createPortalSetupRouter } from '../transport/portal/setup.router.js';
import { createPublicEligibilityRouter } from '../transport/public/eligibility.router.js';
import { createPublicPharmacyOnboardingRouter } from '../transport/public/pharmacy-onboarding.router.js';
import { createPublicWorldpayApplicationRouter } from '../transport/public/worldpay-application.router.js';
import { createPortalWorldpayApplicationRouter } from '../transport/portal/worldpay-application.router.js';
import { createPortalDemoPharmaciesRouter } from '../transport/portal/demo-pharmacies.router.js';
import { createPortalOnboardingEmailsRouter } from '../transport/portal/onboarding-emails.router.js';
import { createPublicPartnerTermsRouter } from '../transport/public/partner-terms.router.js';
import { createPortalPartnerTermsRouter } from '../transport/portal/partner-terms.router.js';
import { createPortalPrescriptionRouter } from '../transport/portal/prescription.router.js';
import { createPortalOrderRouter } from '../transport/portal/order.router.js';
import { createPublicPaymentRouter } from '../transport/public/payment.router.js';
import { createPortalPaymentRouter } from '../transport/portal/payment.router.js';
import { createPortalFulfilmentRouter } from '../transport/portal/fulfilment.router.js';
import { createPortalPharmacyRouter } from '../transport/portal/pharmacy.router.js';
import { createPublicPostcodeSearchRouter } from '../transport/public/postcode-search.router.js';
import { createPublicIntakeV2Router } from '../transport/public/intake-v2.router.js';
import { createPublicUnsubscribeRouter } from '../transport/public/unsubscribe.router.js';
import { createPortalIntakeV2Router } from '../transport/portal/intake-v2.router.js';
import { createContactLogRouter } from '../transport/portal/contact-log.router.js';
import { createOffboardingRouter } from '../transport/portal/offboarding.router.js';
import { createPharmsmartChangesRouter } from '../transport/portal/pharmsmart-changes.router.js';
import { createPharmsmartUnmatchedRouter } from '../transport/portal/pharmsmart-unmatched.router.js';
import { createAdminStaffRouter } from '../transport/portal/admin-staff.router.js';
import { createAdminPatientRouter } from '../transport/portal/admin-patient.router.js';
import { createPortalIntegrationRouter } from '../transport/portal/integration.router.js';
import { createPortalFinanceRouter } from '../transport/portal/finance.router.js';
import { createPortalPharmacyOnboardingRouter } from '../transport/portal/pharmacy-onboarding.router.js';
import { createPortalGoLiveChecklistRouter } from '../transport/portal/go-live-checklist.router.js';
import { createPortalContentPacksRouter } from '../transport/portal/content-packs.router.js';

export function isOriginPermitted(origin: string | undefined): boolean {
  return isPermittedWebOrigin(origin);
}

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }));

  app.use(cors({
    origin: (origin, callback) => {
      if (isOriginPermitted(origin)) {
        callback(null, true);
      } else {
        callback(new HttpError(403, 'CORS origin denied.', 'CORS_DENIED'));
      }
    },
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'x-csrf-token',
      'X-Request-ID',
      'x-request-id',
      'X-Surface',
      'x-surface',
      'Accept',
      'Origin',
      'Cookie',
      'X-Requested-With',
      'X-Firebase-AppCheck',
      'x-firebase-appcheck',
    ],
    exposedHeaders: ['X-Request-ID', 'x-request-id', 'X-CSRF-Token', 'x-csrf-token'],
  }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const supplied = req.get('x-request-id');
    req.requestId = supplied && /^[A-Za-z0-9._:-]{8,128}$/.test(supplied)
      ? supplied
      : crypto.randomUUID();
    res.setHeader('X-Request-ID', req.requestId);
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  // After the body parsers, whose stream callbacks would drop the async context.
  app.use(requestIpStore);
  app.use(requireAppCheck);

  // Mount v1 routers
  app.use('/v1', createAuthRouter());
  app.use('/v1', createDirectoryRouter());
  app.use('/v1', createPortalSetupRouter());
  app.use('/v1', createPublicEligibilityRouter());
  app.use('/v1', createPublicPharmacyOnboardingRouter());
  app.use('/v1', createPublicWorldpayApplicationRouter());
  app.use('/v1', createPortalWorldpayApplicationRouter());
  app.use('/v1', createPortalDemoPharmaciesRouter());
  app.use('/v1', createPortalOnboardingEmailsRouter());
  app.use('/v1', createPublicPartnerTermsRouter());
  app.use('/v1', createPortalPartnerTermsRouter());
  app.use('/v1', createPublicUnsubscribeRouter());
  app.use('/v1', createPortalPrescriptionRouter());
  app.use('/v1', createPortalOrderRouter());
  app.use('/v1', createPublicPaymentRouter());
  app.use('/v1', createPortalPaymentRouter());
  app.use('/v1', createPortalFulfilmentRouter());
  app.use('/v1', createPortalPharmacyRouter());
  app.use('/v1', createAdminPatientRouter());
  app.use('/v1', createAdminStaffRouter());
  app.use('/v1', createPortalIntegrationRouter());
  app.use('/v1', createPortalFinanceRouter());
  app.use('/v1', createPortalPharmacyOnboardingRouter());
  app.use('/v1', createPortalGoLiveChecklistRouter());
  app.use('/v1', createPortalContentPacksRouter());
  app.use('/v1', createContactLogRouter());
  app.use('/v1', createOffboardingRouter());
  app.use('/v1', createPharmsmartChangesRouter());
  app.use('/v1', createPharmsmartUnmatchedRouter());
  app.use('/v2', createPublicIntakeV2Router());
  app.use('/v2', createPublicPostcodeSearchRouter());
  app.use('/v2', createPortalIntakeV2Router());

  // Health check endpoint (storage neutral)
  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok', runtime: 'sql-connect', timestamp: new Date().toISOString() });
  });

  function jsonNotFound(req: Request, res: Response) {
    res.status(404).json({
      code: 'NOT_FOUND',
      message: 'Not found.',
      requestId: req.requestId || 'unknown',
    });
  }

  app.use('/v1', jsonNotFound);
  app.use('/v2', jsonNotFound);

  // Global error handler (prevents information leakage)
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = req.requestId || (req.headers['x-request-id'] as string) || 'unknown';

    if (error instanceof z.ZodError) {
      res.status(400).json({
        code: 'INVALID_INPUT',
        message: 'The request contains invalid or missing fields.',
        details: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
        requestId,
      });
      return;
    }

    if (error instanceof HttpError) {
      res.status(error.statusCode).json({
        code: error.code,
        message: error.message,
        details: error.details,
        requestId,
      });
      return;
    }

    // Generic fallback for unhandled exceptions
    console.error('Unhandled server error:', { error, requestId });
    res.status(500).json({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
      requestId,
    });
  });

  return app;
}
