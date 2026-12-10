import { formatOrganisationAddress, parseLegacyAddressBlob } from '../geography/address.js';
import { normaliseUkPostcode } from '../geography/postcode.js';
import { normaliseGphcNumber, type PharmsmartDetails } from '../identity/pharmsmart-sso.js';
import { normaliseOdsCode, ODS_CODE_PATTERN } from '../patient-contact/contact-log.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';

export type { PharmsmartDetails };

/** The branch address as one value: a pharmacy accepts or rejects the whole address, not a line. */
export type PharmsmartAddress = {
  addressLine1: string;
  addressLine2: string | null;
  locality: string;
  postcode: string;
};

export type PharmsmartFieldKey = 'pharmacyName' | 'address' | 'odsCode' | 'gphcNumber';
export type PharmsmartFieldValue = string | PharmsmartAddress;

type BranchDetails = Pick<OrganisationRecord,
  'name' | 'gphcNumber' | 'address' | 'addressLine1' | 'addressLine2' | 'locality' | 'postcode' | 'odsCode'>;

type TrackedField = {
  key: PharmsmartFieldKey;
  label: string;
  /** False: only HHH admin may accept or reject it. */
  pharmacyMayDecide: boolean;
  fromPayload: (details: PharmsmartDetails) => PharmsmartFieldValue | null;
  fromBranch: (branch: BranchDetails) => PharmsmartFieldValue | null;
  /** The value reduced to what counts as "the same": case, spacing and punctuation of a postcode do not. */
  compareKey: (value: PharmsmartFieldValue) => string;
};

function text(value: string | null | undefined) {
  const compact = value?.replace(/\s+/g, ' ').trim();
  return compact ? compact : null;
}

function loose(value: string | null | undefined) {
  return text(value)?.toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim() ?? '';
}

function postcodeOrNull(value: string | null | undefined) {
  const raw = text(value);
  if (!raw) return null;
  try {
    return normaliseUkPostcode(raw);
  } catch {
    return null;
  }
}

function odsOrNull(value: string | null | undefined) {
  const raw = text(value);
  if (!raw) return null;
  const ods = normaliseOdsCode(raw);
  return ODS_CODE_PATTERN.test(ods) ? ods : null;
}

/** PharmSmart's address1-3, town and postcode. Without a first line, town and a valid postcode it is not an address. */
export function pharmsmartAddress(details: Pick<PharmsmartDetails, 'address1' | 'address2' | 'address3' | 'town' | 'postcode'>): PharmsmartAddress | null {
  const addressLine1 = text(details.address1);
  const locality = text(details.town);
  const postcode = postcodeOrNull(details.postcode);
  if (!addressLine1 || !locality || !postcode) return null;
  const extra = [text(details.address2), text(details.address3)].filter((part): part is string => Boolean(part));
  return { addressLine1, addressLine2: extra.length ? extra.join(', ') : null, locality, postcode };
}

/** The branch's address as HHH holds it. An older branch has only the one-line address. */
function branchAddress(branch: BranchDetails): PharmsmartAddress | null {
  const structured = {
    addressLine1: text(branch.addressLine1),
    addressLine2: text(branch.addressLine2),
    locality: text(branch.locality),
    postcode: postcodeOrNull(branch.postcode),
  };
  if (structured.addressLine1 && structured.locality && structured.postcode) {
    return { ...structured, addressLine1: structured.addressLine1, locality: structured.locality, postcode: structured.postcode };
  }
  const legacy = text(branch.address) ? parseLegacyAddressBlob(branch.address ?? '') : null;
  const legacyPostcode = postcodeOrNull(legacy?.postcode);
  if (!legacy || !legacyPostcode) return null;
  // The legacy parser reads the last part before the postcode as a county. On a pharmacy's
  // own one-line address it is usually the town, so the parts are laid out again here.
  const parts = [legacy.addressLine1, legacy.addressLine2, legacy.locality, legacy.county]
    .map(part => text(part))
    .filter((part): part is string => Boolean(part));
  if (parts.length < 2) return null;
  return {
    addressLine1: parts[0]!,
    addressLine2: parts.length > 2 ? parts.slice(1, -1).join(', ') : null,
    locality: parts.at(-1)!,
    postcode: legacyPostcode,
  };
}

/** The whole address on one line: which line a part sits on does not make it a different address. */
function addressCompareKey(value: PharmsmartFieldValue) {
  if (typeof value === 'string') return loose(value);
  return loose([value.addressLine1, value.addressLine2, value.locality, value.postcode.replace(/\s+/g, '')].filter(Boolean).join(' '));
}

/**
 * The details HHH tracks from PharmSmart. Adding a payload field later is one entry here
 * plus how an accept writes it (application/organisation/pharmsmart-changes.service.ts).
 */
export const PHARMSMART_TRACKED_FIELDS: readonly TrackedField[] = [
  {
    key: 'pharmacyName',
    label: 'Pharmacy name',
    pharmacyMayDecide: true,
    // PharmSmart's trading name is the pharmacy's name; HHH's `tradingName` holds the company.
    fromPayload: details => text(details.tradingName)?.slice(0, 160) ?? null,
    fromBranch: branch => text(branch.name),
    compareKey: value => loose(value as string),
  },
  {
    key: 'address',
    label: 'Address',
    pharmacyMayDecide: true,
    fromPayload: details => pharmsmartAddress(details),
    fromBranch: branch => branchAddress(branch),
    compareKey: addressCompareKey,
  },
  {
    key: 'odsCode',
    label: 'ODS code',
    pharmacyMayDecide: true,
    fromPayload: details => odsOrNull(details.odsCode),
    fromBranch: branch => odsOrNull(branch.odsCode),
    compareKey: value => (value as string).toUpperCase(),
  },
  {
    key: 'gphcNumber',
    label: 'GPhC premises number',
    // The branch's regulatory identity and its sign-in fallback: HHH admin decides.
    pharmacyMayDecide: false,
    fromPayload: details => text(details.gphcNumber)?.replace(/\s+/g, '') ?? null,
    fromBranch: branch => text(branch.gphcNumber)?.replace(/\s+/g, '') ?? null,
    compareKey: value => normaliseGphcNumber(value as string) ?? '',
  },
];

export function trackedField(key: string): TrackedField | null {
  return PHARMSMART_TRACKED_FIELDS.find(field => field.key === key) ?? null;
}

export type PharmsmartDetailAction =
  /** HHH has nothing for this field: take PharmSmart's value straight away. */
  | { action: 'fill'; field: PharmsmartFieldKey; proposed: PharmsmartFieldValue }
  /** HHH and PharmSmart disagree: the pharmacy or HHH admin decides. */
  | { action: 'propose'; field: PharmsmartFieldKey; current: PharmsmartFieldValue; proposed: PharmsmartFieldValue }
  /** They agree: a pending change for this field is no longer needed. */
  | { action: 'same'; field: PharmsmartFieldKey };

/** One action per tracked field PharmSmart sent a usable value for. */
export function diffPharmsmartDetails(branch: BranchDetails, details: PharmsmartDetails): PharmsmartDetailAction[] {
  const actions: PharmsmartDetailAction[] = [];
  for (const field of PHARMSMART_TRACKED_FIELDS) {
    const proposed = field.fromPayload(details);
    if (proposed === null) continue;
    const current = field.fromBranch(branch);
    if (current === null) {
      actions.push({ action: 'fill', field: field.key, proposed });
    } else if (field.compareKey(current) === field.compareKey(proposed)) {
      actions.push({ action: 'same', field: field.key });
    } else {
      actions.push({ action: 'propose', field: field.key, current, proposed });
    }
  }
  return actions;
}

/** Whether two stored values are the same change (a re-sent value, or one already rejected). */
export function samePharmsmartValue(field: PharmsmartFieldKey, left: unknown, right: unknown) {
  const tracked = trackedField(field);
  if (!tracked || left === null || left === undefined || right === null || right === undefined) return false;
  return tracked.compareKey(left as PharmsmartFieldValue) === tracked.compareKey(right as PharmsmartFieldValue);
}

/** The value as one line, for lists and audit details. */
export function formatPharmsmartValue(value: unknown) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  const address = value as Partial<PharmsmartAddress>;
  return formatOrganisationAddress({
    addressLine1: address.addressLine1 ?? null,
    addressLine2: address.addressLine2 ?? null,
    locality: address.locality ?? null,
    postcode: address.postcode ?? null,
  });
}

/** The branch's current value for a tracked field, as an accept would compare it. */
export function branchValue(field: PharmsmartFieldKey, branch: BranchDetails) {
  return trackedField(field)?.fromBranch(branch) ?? null;
}
