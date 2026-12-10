/**
 * A pharmacy person's job, chosen by them (10 Dec 2026). A label only: it never changes what
 * they can see or do, which stays with StaffRole.
 */
export const STAFF_JOB_ROLES = ['SUPERINTENDENT', 'PHARMACIST', 'MANAGER', 'STAFF'] as const;
export type StaffJobRole = (typeof STAFF_JOB_ROLES)[number];

/** A stored or sent value as a job role. Anything unknown or missing reads as Staff. */
export function staffJobRole(value: unknown): StaffJobRole {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return (STAFF_JOB_ROLES as readonly string[]).includes(upper) ? upper as StaffJobRole : 'STAFF';
}
