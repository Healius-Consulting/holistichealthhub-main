import { applyWorldpayRetention } from './application/worldpay-application/applications.js';
import { sqlWorldpayDeps } from './application/worldpay-application/sql-deps.js';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  accrueAnnualPatientFees,
  updatePatientRetentionStates,
} from './application/patient-finance/patient-finance.js';
import { refreshAllCuraleafQuoteBanks } from './application/integrations/curaleaf-quote-bank.service.js';
import { reconcilePendingWorldpayPayments } from './application/payments/worldpay-reconciliation.js';
import { applyRetention } from './application/retention/apply-retention.js';
import { applyExitRetention } from './application/organisation/offboarding.service.js';
import { SqlExitRepository } from './repositories/sql/exit.sql.js';
import { StorageProvider } from './providers/storage/storage.provider.js';
import { auth } from './bootstrap/firebase.js';
import { runEvery } from './application/workers/cadence.js';
import { cleanupAbandonedPrescriptionFiles } from './application/workers/cleanup-files.js';
import { sqlWorkerDeps } from './application/workers/deps.js';
import { deliverPatientMessages } from './application/workers/deliver-messages.js';
import { maintainPaidOrderFlow } from './application/workers/maintain-orders.js';
import { processPendingPaymentLifecycle } from './application/workers/payment-lifecycle.js';
import { pollCuraleafEvents } from './application/workers/poll-curaleaf.js';
import { retryWaitingCuraleafPlacementsSql } from './application/workers/retry-curaleaf-placements.wiring.js';
import { remindUnsignedPartnerTerms } from './application/workers/partner-terms-reminder.js';
import { SqlPartnerTermsRepository } from './repositories/sql/partner-terms.sql.js';
import { SqlPlatformContentRepository } from './repositories/sql/worldpay-application.sql.js';
import { sqlClickupHooks } from './application/clickup/clickup-hooks.js';
import { createApp } from './bootstrap/app.js';
import { clickupConfig } from './application/clickup/clickup-config.js';
import { readClickupToken } from './application/clickup/clickup-token.js';
import { pruneStaleOnboardingVisits, syncClickup } from './application/clickup/sync-clickup.js';
import { SqlClickupRepository, SqlPharmacyOnboardingVisitRepository } from './repositories/sql/clickup.sql.js';
import { SqlPharmacyOnboardingRepository } from './repositories/sql/pharmacy-onboarding.sql.js';
import { SqlCuraleafQuoteBankRepository } from './repositories/sql/curaleaf-quote-bank.sql.js';
import { SqlIdentityRepository } from './repositories/sql/identity.sql.js';
import { deleteIntegrationSecret, exitSecretClient } from './application/integrations/integration-secrets.js';
import { SqlIntegrationRepository } from './repositories/sql/integration.sql.js';
import { SqlIntakeRepository } from './repositories/sql/intake.sql.js';
import { SqlPatientFinanceRepository } from './repositories/sql/patient-finance.sql.js';
import { SqlPatientRepository } from './repositories/sql/patient.sql.js';

const app = createApp();
const WORLDPAY_SWEEP_MS = 10_000;
const eventPollingEnabled = process.env.CURALEAF_EVENT_POLLING_ENABLED !== 'false';

function patientFinanceDeps() {
  return {
    patientRepo: new SqlPatientRepository(),
    patientFinanceRepo: new SqlPatientFinanceRepository(),
  };
}

export const apiLondon = onRequest({
  region: 'europe-west2',
  timeoutSeconds: 60,
  // 256 MiB idled at 85-92% (Firebase SDK plus the PDF, xlsx and zip libraries) and ran out on 30 Nov 2026.
  memory: '512MiB',
  minInstances: 1,
  maxInstances: 10,
}, app);

export const accrueAnnualPatientFeesLondon = onSchedule({
  schedule: '0 2 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 120,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const summary = await accrueAnnualPatientFees(patientFinanceDeps());
  console.log('Annual patient fee accrual complete', summary);
});

export const updatePatientRetentionLondon = onSchedule({
  schedule: '15 2 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 120,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  console.log('Patient retention update complete', await updatePatientRetentionStates(patientFinanceDeps()));
});

/**
 * Enforces the retention table published at /privacy section 6 — not to be confused
 * with updatePatientRetentionLondon above, which marks patients inactive from their
 * dispense cadence and is a CRM lifecycle job, not erasure.
 *
 * Runs after the other nightly jobs so a record is not deleted from under one of them
 * mid-run. Failures are reported per record and the run continues, so a single stuck
 * row cannot quietly suspend deletion for everyone.
 */
export const applyDataRetentionLondon = onSchedule({
  schedule: '45 3 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 540,
  memory: '512MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const run = await applyRetention({
    intakeRepo: new SqlIntakeRepository(),
    identityRepo: new SqlIdentityRepository(),
  });
  console.log('Data retention run complete', {
    examined: run.examined,
    reduced: run.reduced.length,
    deleted: run.deleted.length,
    failed: run.failed.length,
  });
  // Surface stuck records loudly: a retention promise that silently stops being kept
  // is the failure mode that matters, and nothing else in the run reports it.
  for (const failure of run.failed) {
    console.error('Data retention failed for a record', { id: failure.id, reason: failure.reason });
  }
  // 2.11: "visited, not submitted" records go after 12 months with no submission.
  try {
    const onboardingRepo = new SqlPharmacyOnboardingRepository();
    console.log('Onboarding visit pruning complete', await pruneStaleOnboardingVisits({
      visitRepo: new SqlPharmacyOnboardingVisitRepository(),
      findLatestRequest: gphcNumber => onboardingRepo.findLatestByGphc(gphcNumber),
    }));
  } catch (error) {
    console.error('Onboarding visit pruning failed', error instanceof Error ? error.message : 'unknown');
  }
  // Worldpay applications: principals, bank details and files go 30 days after closing; stale drafts after 90.
  try {
    console.log('Worldpay application retention complete', await applyWorldpayRetention(sqlWorldpayDeps()));
  } catch (error) {
    console.error('Worldpay application retention failed', error instanceof Error ? error.message : 'unknown');
  }
});

/**
 * Partner Terms 6.3 (Release C). For each offboarded branch: 60 days on, its patient
 * records are scrubbed in place (once admin has made the exit export; until then it
 * logs an error every night); six years on, the branch and the rest of it is deleted.
 */
export const applyExitRetentionLondon = onSchedule({
  schedule: '15 4 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 540,
  memory: '512MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const identityRepo = new SqlIdentityRepository();
  const run = await applyExitRetention({
    repo: new SqlExitRepository(),
    storage: new StorageProvider(),
    audit: entry => identityRepo.appendAudit(entry),
    deleteAuthUsers: async uids => {
      const result = await auth.deleteUsers(uids);
      if (result.failureCount) console.error('Exit purge: some sign-in accounts were not deleted', { failed: result.failureCount });
    },
    deleteSecret: async name => { await deleteIntegrationSecret(exitSecretClient(), name); },
  });
  console.log('Exit retention run complete', {
    examined: run.examined,
    scrubbed: run.scrubbed.length,
    purged: run.purged.length,
    blocked: run.blocked.length,
    failed: run.failed.length,
  });
  for (const failure of run.failed) console.error('Exit retention failed for a branch', failure);
});

export const refreshCuraleafQuoteBankLondon = onSchedule({
  schedule: '0 3 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 540,
  memory: '512MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const integrationRepo = new SqlIntegrationRepository();
  const quoteBankRepo = new SqlCuraleafQuoteBankRepository();
  const connections = await integrationRepo.listConnections();
  const summary = await refreshAllCuraleafQuoteBanks(connections, quoteBankRepo);
  console.log('Curaleaf quote bank refresh complete', { summary });
});

/**
 * Cloud Scheduler cannot run faster than once a minute. This job ticks the
 * Worldpay Payment Queries sweep every 10 seconds inside that minute.
 */
export const reconcileWorldpayPaymentsLondon = onSchedule({
  schedule: 'every 1 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 55,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  const deps = sqlWorkerDeps();
  // 40 s of ticks inside the 55 s timeout: a slow last tick (a Worldpay query can take
  // several seconds) still finishes, where a 50 s window overran into a 504 now and then.
  await runEvery(WORLDPAY_SWEEP_MS, 40_000, async () => {
    const reconciliation = await reconcilePendingWorldpayPayments(deps);
    console.log('Worldpay reconciliation tick', { reconciliation });
  });
});

export const processPaymentLifecycleLondon = onSchedule({
  schedule: 'every 15 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 180,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  console.log('Payment lifecycle complete', await processPendingPaymentLifecycle(sqlWorkerDeps()));
});

export const maintainOrderFlowLondon = onSchedule({
  schedule: 'every 15 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 300,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  console.log('Paid order maintenance complete', await maintainPaidOrderFlow(sqlWorkerDeps()));
});

export const deliverPatientMessagesLondon = onSchedule({
  schedule: 'every 1 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 120,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  console.log('Patient message delivery complete', await deliverPatientMessages(sqlWorkerDeps()));
});

export const pollCuraleafEventsLondon = onSchedule({
  schedule: 'every 1 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 180,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  if (!eventPollingEnabled) return;
  const deps = sqlWorkerDeps();
  const connections = (await deps.integrationRepo.listConnections())
    .filter(connection => connection.integration === 'CURALEAF' && connection.status === 'ACTIVE');
  for (const connection of connections) {
    try {
      const result = await pollCuraleafEvents(connection, deps);
      console.log('Curaleaf event poll complete', result);
    } catch (error) {
      console.error('Curaleaf event poll failed', {
        organisationId: connection.organisationId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  // Curaleaf's event feeds can miss changes (a verified prescriber never appeared in
  // /v1/prescriber-events/), so paid orders still waiting are also checked directly.
  try {
    const summary = await retryWaitingCuraleafPlacementsSql(connections.filter(connection => connection.secretResourceName), deps);
    if (summary && (summary.checked || summary.errors || summary.prescriberAlerts.sent || summary.prescriberAlerts.errors)) console.log('Curaleaf placement retry complete', summary);
  } catch (error) {
    console.error('Curaleaf placement retry failed', { error: error instanceof Error ? error.message : 'Unknown error' });
  }
});

/**
 * The 7-day Partner Terms reminder: once per branch and version, a week after the login
 * prompt was first shown unsigned. Morning, so the email lands in working hours.
 */
export const remindPartnerTermsLondon = onSchedule({
  schedule: '0 9 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 120,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const deps = sqlWorkerDeps();
  const summary = await remindUnsignedPartnerTerms({
    content: new SqlPlatformContentRepository(),
    repo: new SqlPartnerTermsRepository(),
    acceptances: new SqlPharmacyOnboardingRepository(),
    findOrganisation: id => deps.organisationRepo.findOrganisationById(id),
    notifications: deps.notificationRepo,
    clickup: sqlClickupHooks(),
  });
  console.log('Partner Terms reminders complete', summary);
});

export const cleanupPrescriptionFilesLondon = onSchedule({
  schedule: '30 3 * * *',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 300,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 1,
}, async () => {
  const summary = await cleanupAbandonedPrescriptionFiles(sqlWorkerDeps());
  console.log('Prescription file cleanup complete', summary);
});

/**
 * Step 6 (ClickUp, Option A): tells HHH's ClickUp board about partner onboarding,
 * one card per pharmacy, from the ClickUp outbox. One-way; a ClickUp outage only
 * delays it. Until CLICKUP_LIST_ID and the CLICKUP connection's token are set, the
 * events stay queued.
 */
export const syncClickupLondon = onSchedule({
  schedule: 'every 5 minutes',
  timeZone: 'Europe/London',
  region: 'europe-west2',
  timeoutSeconds: 120,
  memory: '256MiB',
  maxInstances: 1,
  retryCount: 0,
}, async () => {
  const integrationRepo = new SqlIntegrationRepository();
  console.log('ClickUp sync complete', await syncClickup({
    clickupRepo: new SqlClickupRepository(),
    config: () => clickupConfig(),
    token: () => readClickupToken(() => integrationRepo.listConnections()),
  }));
});
