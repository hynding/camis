import type { NativeUserFields } from "@camis/adapter-kernel";

/** users-permissions' own user (its content-types/user), which camis writes no field to. */
export const STRAPI_USER_FIELDS: NativeUserFields = {
  username: { types: ["string"], states: { required: true, unique: true, minLength: 3 } },
  // Unique by the plugin's setting unique_email, on unless an administrator turns it off.
  email: { types: ["email", "string"], states: { required: true, unique: true, minLength: 6 } },
  provider: { types: ["string"] },
  password: { types: ["string"], states: { private: true, minLength: 6 } },
  resetPasswordToken: { types: ["string"], states: { private: true } },
  confirmationToken: { types: ["string"], states: { private: true } },
  confirmed: { types: ["boolean"], states: { default: false } },
  blocked: { types: ["boolean"], states: { default: false } },
};
