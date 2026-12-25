import type { ApiStyle, NativeUserFields } from "@camis/adapter-kernel";

/** A stock Laravel app's users. */
const LARAVEL_USER_FIELDS: NativeUserFields = {
  name: { types: ["string"], states: { required: true } },
  email: { types: ["email", "string"], states: { required: true, unique: true } },
  password: { types: ["string"], states: { required: true, private: true } },
};

/** The users of the Strapi API style, as Strapi's users-permissions keeps them. */
const STRAPI_STYLE_USER_FIELDS: NativeUserFields = {
  username: { types: ["string"], states: { required: true, unique: true } },
  email: { types: ["email", "string"], states: { required: true, unique: true } },
  provider: { types: ["string"] },
  password: { types: ["string"], states: { private: true } },
  resetPasswordToken: { types: ["string"], states: { private: true } },
  confirmationToken: { types: ["string"], states: { private: true } },
  confirmed: { types: ["boolean"], states: { default: false } },
  blocked: { types: ["boolean"], states: { default: false } },
};

/** The fields of the app's own users, which camis adds no column of the IR's to. */
export const userFieldsOf = (apiStyle: ApiStyle): NativeUserFields =>
  apiStyle === "strapi" ? STRAPI_STYLE_USER_FIELDS : LARAVEL_USER_FIELDS;
