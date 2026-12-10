import type { StaffJobRole } from './jobRole';
import { createContext } from 'react';
import type { AuthState } from './types';

export interface TotpEnrollmentDetails {
  secretKey: string;
  qrCodeUrl: string;
}

export interface AuthContextValue {
  state: AuthState;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithPharmsmart: (token: string) => Promise<void>;
  completePharmsmartSetup: (input: { email: string; firstName: string; lastName: string; jobRole?: StaffJobRole }) => Promise<void>;
  /** Saves the signed-in person's own job label (a label only). */
  changeOwnJobRole: (jobRole: StaffJobRole) => Promise<void>;
  /** Sends the 6-digit code from the email; on a match the PharmSmart sign-in opens. */
  confirmPharmsmartEmailCode: (code: string) => Promise<void>;
  /** Back from the code step to the name and email form. */
  changePharmsmartEmail: () => void;
  clearPharmsmartSetup: () => void;
  signOutStaff: (reason?: string) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  refreshVerification: () => Promise<void>;
  beginTotpEnrollment: () => Promise<TotpEnrollmentDetails>;
  completeTotpEnrollment: (code: string) => Promise<void>;
  completeMfaChallenge: (code: string) => Promise<void>;
  continueSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
