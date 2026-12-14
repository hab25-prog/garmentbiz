export type MembershipRole =
  | "OWNER"
  | "ADMIN"
  | "MANAGER"
  | "ACCOUNTANT"
  | "INVENTORY_MANAGER"
  | "PRODUCTION_MANAGER"
  | "EMPLOYEE";

export type UserLanguage = "en" | "am";
export type UserTheme = "LIGHT" | "DARK" | "SYSTEM";

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  email: string;
  language: UserLanguage;
  theme: UserTheme;
}

export interface BusinessMembership {
  role: MembershipRole;
  business: {
    id: string;
    name: string;
  };
}

export interface AuthenticatedProfile {
  user: AuthenticatedUser;
  membership: BusinessMembership;
}

export interface AuthenticatedSession extends AuthenticatedProfile {
  accessToken: string;
}

export interface RegisterInput {
  fullName: string;
  verificationProof: string;
  password: string;
  businessName: string;
  language?: UserLanguage;
}

export interface RegistrationCodeResult {
  success: true;
  message: string;
  data: { retryAfterSeconds: number };
}

export interface RegistrationEmailProof {
  proof: string;
  expiresAt: string;
}

export interface RegistrationAcceptedResponse {
  success: true;
  message: string;
}

export interface EmailVerificationResponse {
  success: true;
  message: string;
}

export interface LoginInput {
  email: string;
  password: string;
  businessId?: string;
}

export interface CsrfTokenResponse {
  csrfToken: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
}
