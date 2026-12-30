import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

/**
 * The gap of a target that cannot screen sign-ups, where the project asks for it: an error, since
 * a sign-up the screen would have refused (an age, a role it may not take) would be let through.
 */
export const signUpGap = (document: IrDocument, reason: string): CapabilityGap[] =>
  document.accounts?.signUp === undefined
    ? []
    : [
        {
          feature: "signUp",
          location: {},
          severity: "error",
          message: `accounts.signUp is not generated: ${reason}; a sign-up it would refuse would be let through`,
        },
      ];
