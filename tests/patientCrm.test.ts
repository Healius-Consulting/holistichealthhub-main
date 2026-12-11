import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampDateInput,
  settleDateInput,
  comparePatientSortValues,
  PATIENT_SORT_DEFAULT_DIRECTION,
  patientSortDirectionLabel,
  directoryStatusMatchesChip,
  enquiryDirectoryStatus,
  referralPeriodApplies,
  patientCrmGroup,
  patientCrmLane,
  patientCrmRecordKey,
  patientCrmStatusMeta,
  patientAttention,
  patientStatusPill,
  patientUrgencyRank,
  PATIENT_DIRECTORY_CHIPS,
  recordMatchesPatientFilter,
} from '../src/utils/patientCrm.ts';

const enquiry = {
  kind: 'enquiry' as const,
  journey: 'enquiry' as const,
  hasCrmRecord: false,
  hasOpenOrder: false,
  needsAction: false,
  readyForCollection: false,
};

const active = {
  kind: 'patient' as const,
  journey: 'active' as const,
  hasCrmRecord: true,
  hasOpenOrder: false,
  needsAction: false,
  readyForCollection: false,
};

const onOrder = { ...active, hasOpenOrder: true };
const needsAction = { ...active, hasOpenOrder: true, needsAction: true };
const ready = { ...active, hasOpenOrder: true, readyForCollection: true };
const declined = { ...active, journey: 'declined' as const, hasCrmRecord: true, hasOpenOrder: false };

test('all filter includes enquiries and patients together', () => {
  assert.equal(recordMatchesPatientFilter(enquiry, 'all'), true);
  assert.equal(recordMatchesPatientFilter(active, 'all'), true);
  assert.equal(recordMatchesPatientFilter(declined, 'all'), true);
});

test('status filters keep enquiries and operational patients distinct', () => {
  assert.equal(recordMatchesPatientFilter(enquiry, 'enquiries'), true);
  assert.equal(recordMatchesPatientFilter(active, 'enquiries'), false);
  assert.equal(recordMatchesPatientFilter(active, 'active'), true);
  assert.equal(recordMatchesPatientFilter(enquiry, 'active'), false);
  assert.equal(recordMatchesPatientFilter(onOrder, 'on-order'), true);
  assert.equal(recordMatchesPatientFilter(needsAction, 'needs-action'), true);
  assert.equal(recordMatchesPatientFilter(ready, 'ready'), true);
  assert.equal(recordMatchesPatientFilter(declined, 'declined'), true);
  assert.equal(recordMatchesPatientFilter(active, 'declined'), false);
});

test('board lanes keep new enquiries out of referred and active', () => {
  assert.equal(patientCrmLane(enquiry), 'enquiries');
  assert.equal(patientCrmLane(active), 'care');
  assert.equal(patientCrmLane(needsAction), 'needs-action');
  assert.equal(patientCrmLane(declined), 'declined');
});

test('grouped all-view ranks action, enquiries and care without overlap', () => {
  assert.equal(patientCrmGroup(needsAction), 'needs-action');
  assert.equal(patientCrmGroup(enquiry), 'enquiries');
  assert.equal(patientCrmGroup(ready), 'ready');
  assert.equal(patientCrmGroup(onOrder), 'on-order');
  assert.equal(patientCrmGroup(active), 'care');
  assert.equal(patientCrmGroup(declined), 'declined');
});

test('status copy stays textual for colour-independent reading', () => {
  const meta = patientCrmStatusMeta({ ...enquiry, statusLabel: 'New enquiry' });
  assert.equal(meta.label, 'New Enquiry');
  assert.match(meta.description, /HHH/);
  assert.equal(meta.tone, 'info');
  assert.equal(patientCrmRecordKey('patient', 'abc'), 'patient:abc');
});

test('open enquiries are New until HHH records progress, and sit on All and Enquiries', () => {
  assert.equal(enquiryDirectoryStatus('New enquiry'), 'New enquiry');
  assert.equal(enquiryDirectoryStatus('In progress'), 'In progress');
  assert.equal(enquiryDirectoryStatus('Under HHH review'), 'In progress');
  for (const status of ['New enquiry', 'In progress'] as const) {
    assert.equal(directoryStatusMatchesChip(status, 'all'), true);
    assert.equal(directoryStatusMatchesChip(status, 'Enquiries'), true);
    assert.equal(directoryStatusMatchesChip(status, 'Referred'), false);
    assert.equal(directoryStatusMatchesChip(status, 'Declined'), false);
  }
  assert.equal(directoryStatusMatchesChip('Referred', 'Referred'), true);
  assert.equal(directoryStatusMatchesChip('Referred', 'Enquiries'), false);
});

test('declined and withdrawn enquiries both sit under Declined', () => {
  for (const status of ['Declined', 'Withdrawn'] as const) {
    assert.equal(enquiryDirectoryStatus(status), status);
    assert.equal(directoryStatusMatchesChip(status, 'Declined'), true);
    assert.equal(directoryStatusMatchesChip(status, 'Enquiries'), false);
  }
  const closed = { ...enquiry, journey: 'declined' as const };
  assert.equal(patientCrmGroup(closed), 'declined');
  assert.equal(patientCrmStatusMeta({ ...closed, statusLabel: 'Withdrawn' }).label, 'Withdrawn');
  assert.equal(patientCrmStatusMeta({ ...closed, statusLabel: 'Declined' }).label, 'Declined');
});

test('sorting flips direction and keeps blanks at the bottom either way', () => {
  const values = ['2026-03-01', '', '2026-01-01', '2026-02-01'];
  assert.deepEqual([...values].sort((a, b) => comparePatientSortValues(a, b, 'asc')), ['2026-01-01', '2026-02-01', '2026-03-01', '']);
  assert.deepEqual([...values].sort((a, b) => comparePatientSortValues(a, b, 'desc')), ['2026-03-01', '2026-02-01', '2026-01-01', '']);
  assert.equal(PATIENT_SORT_DEFAULT_DIRECTION.name, 'asc');
  assert.equal(PATIENT_SORT_DEFAULT_DIRECTION.referral, 'desc');
  assert.equal(patientSortDirectionLabel('name', 'desc'), 'Z to A');
  assert.equal(patientSortDirectionLabel('payment', 'asc'), 'Oldest first');
});

test('custom range dates never run past today or before the start of records', () => {
  const today = '2026-10-23';
  assert.equal(clampDateInput('2026-10-01', today), '2026-10-01');
  assert.equal(clampDateInput('4566-10-01', today), today);
  assert.equal(clampDateInput('202610-10-23', today), null);
  assert.equal(clampDateInput('', today), '');
  assert.equal(settleDateInput('0202-10-01', '2020-01-01', today), '2020-01-01');
  assert.equal(settleDateInput('2027-01-01', '2020-01-01', today), today);
  assert.equal(settleDateInput('', '2020-01-01', today), '');
});

test('the referral period narrows the Referred tag and no other', () => {
  assert.equal(referralPeriodApplies('Referred'), true);
  for (const chip of ['all', 'Enquiries', 'Active', 'Inactive', 'Declined'] as const) {
    assert.equal(referralPeriodApplies(chip), false);
  }
});

test('list tags follow the queue group and use distinct tones', () => {
  assert.deepEqual(
    { label: patientCrmStatusMeta(needsAction).label, tone: patientCrmStatusMeta(needsAction).tone },
    { label: 'Needs Action', tone: 'danger' },
  );
  assert.deepEqual(
    { label: patientCrmStatusMeta(onOrder).label, tone: patientCrmStatusMeta(onOrder).tone },
    { label: 'On Order', tone: 'curaleaf-picking' },
  );
  assert.deepEqual(
    { label: patientCrmStatusMeta(active).label, tone: patientCrmStatusMeta(active).tone },
    { label: 'Active', tone: 'paid' },
  );
  assert.equal(patientCrmStatusMeta({ ...onOrder, statusLabel: 'Awaiting payment' }).label, 'Awaiting Payment');
  assert.equal(patientCrmStatusMeta({ ...onOrder, statusLabel: 'Awaiting payment' }).tone, 'warning');
});

const attentionOf = (record: typeof active, extra: Partial<Parameters<typeof patientAttention>[0]> = {}) => {
  const meta = patientCrmStatusMeta(record);
  return patientAttention({
    group: patientCrmGroup(record),
    statusLabel: meta.label,
    directoryStatus: 'Active',
    overdueCollection: false,
    unseenEnquiry: false,
    ...extra,
  });
};

test('Needs Attention gathers what waits on the pharmacy, and nothing that waits on others', () => {
  assert.equal(attentionOf(needsAction), 'action');
  assert.equal(attentionOf(ready, { overdueCollection: true }), 'collection-overdue');
  assert.equal(attentionOf(onOrder, { statusLabel: 'Awaiting Payment' }), 'awaiting-payment');
  assert.equal(attentionOf(active, { directoryStatus: 'Inactive' }), 'reorder-overdue');
  // A closed record cannot be reordered, so it is not on the list.
  assert.equal(attentionOf(declined, { directoryStatus: 'Inactive' }), null);
  assert.equal(patientAttention({ group: 'enquiries', statusLabel: 'New Enquiry', directoryStatus: 'New enquiry', overdueCollection: false, unseenEnquiry: true }), 'new-enquiry');
  // Waiting on the patient or Curaleaf, or already seen: not the pharmacy's move.
  assert.equal(attentionOf(ready), null);
  assert.equal(attentionOf(onOrder), null);
  assert.equal(attentionOf(active), null);
  assert.equal(patientAttention({ group: 'enquiries', statusLabel: 'New Enquiry', directoryStatus: 'New enquiry', overdueCollection: false, unseenEnquiry: false }), null);
});

test('the Needs Attention tab sits second and filters on attention alone', () => {
  assert.equal(PATIENT_DIRECTORY_CHIPS[1], 'Needs Attention');
  assert.equal(directoryStatusMatchesChip('Active', 'Needs Attention', 'collection-overdue'), true);
  assert.equal(directoryStatusMatchesChip('Active', 'Needs Attention', null), false);
  assert.equal(directoryStatusMatchesChip('Active', 'Active', 'collection-overdue'), true);
});

test('the list opens most urgent first: action, overdue collection, payment, enquiry, reorder, then the rest', () => {
  const ranks = [
    patientUrgencyRank('action', 'needs-action'),
    patientUrgencyRank('collection-overdue', 'ready'),
    patientUrgencyRank('awaiting-payment', 'on-order'),
    patientUrgencyRank('new-enquiry', 'enquiries'),
    patientUrgencyRank('reorder-overdue', 'care'),
    patientUrgencyRank(null, 'ready'),
    patientUrgencyRank(null, 'on-order'),
    patientUrgencyRank(null, 'enquiries'),
    patientUrgencyRank(null, 'care'),
    patientUrgencyRank(null, 'declined'),
  ];
  assert.deepEqual([...ranks].sort((a, b) => a - b), ranks);
  assert.equal(new Set(ranks).size, ranks.length);
  assert.equal(PATIENT_SORT_DEFAULT_DIRECTION.attention, 'asc');
  assert.equal(patientSortDirectionLabel('attention', 'asc'), 'Most urgent first');
});

test('one status per patient: the moving order while there is one, otherwise where they sit in care', () => {
  const pill = (record: typeof active, status: Parameters<typeof patientStatusPill>[2]) =>
    patientStatusPill(patientCrmStatusMeta(record), patientCrmGroup(record), status);
  assert.deepEqual(pill(ready, 'Active'), { label: 'Ready to Collect', className: 'order-tone--ready' });
  assert.deepEqual(pill(needsAction, 'Active'), { label: 'Needs Action', className: 'order-tone--danger' });
  assert.deepEqual(pill(active, 'Active'), { label: 'Active', className: 'order-tone--paid' });
  assert.deepEqual(pill(active, 'Inactive'), { label: 'Inactive', className: 'order-tone--warning' });
  assert.deepEqual(pill({ ...active, journey: 'referred' }, 'Referred'), { label: 'Referred', className: 'is-referred' });
  assert.equal(pill(enquiry, 'New enquiry').label, 'New Enquiry');
});


test('the patient record and list share one status, and referred patients can be ordered for', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../src/pages/Patients.tsx', import.meta.url), 'utf8');
  // The dialog takes the list's pill, so the two never disagree.
  assert.match(page, /<PatientCrmDetail\s+record=\{record\}\s+pill=\{pill\}/);
  assert.match(page, /<EnquiryCrmDetail record=\{record\} pill=\{pill\} \/>/);
  // Referred no longer hides New Order: Create Order already takes referred patients.
  assert.match(page, /const canOrder = \(workspaceLive \|\| trainingDraft\) && canCreateOrderForPatient\(patient\.crmPatient\);/);
  assert.doesNotMatch(page, /\{referredOnly \? null : \(\s*<header/);
  // The overdue warning leads the record and names the order.
  assert.match(page, /patient-record-alert patient-record-alert--top/);
  assert.match(page, /Order \$\{orderReference\(order\)\} has been ready to collect for \$\{days\} days\./);
  // The enquiry record has no disabled button standing in for a message.
  assert.doesNotMatch(page, /Orders Locked/);
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.match(css, /\.patient-record-alert\.patient-record-alert--top\{ order: -1; \}/);
});
