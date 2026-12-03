import type { CapabilityGap } from "@camis/ir-schema";

/**
 * Strapi's users-permissions tells a caller whether an account exists, and the generated project
 * keeps its answers: hiding it would mean replacing registration, sign-in and the confirmation
 * resend, and mailing a taken address in place of the answer, which the plugin does not do.
 */
export const ACCOUNT_EXISTENCE_GAP: CapabilityGap = {
  feature: "accountExistence",
  location: {},
  severity: "downgrade",
  message:
    'Strapi\'s users-permissions tells a caller whether an account exists: registration answers a taken address or username "Email or Username are already taken", sign-in with the right password "Your account email is not confirmed" or "Your account has been blocked by an administrator", and the confirmation resend "Already confirmed" or "User blocked"; the generated project answers as Strapi does and does not hide account existence',
};
