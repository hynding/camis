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

/** The columns of a stock Laravel app's `users`. */
const LARAVEL_USER_COLUMNS = [
  "id",
  "name",
  "email",
  "email_verified_at",
  "password",
  "remember_token",
  "created_at",
  "updated_at",
];

/** Those the Strapi API style's migrations add to it. */
const STRAPI_STYLE_USER_COLUMNS = [
  "username",
  "document_id",
  "provider",
  "reset_password_token",
  "confirmation_token",
  "confirmed",
  "blocked",
];

/** The columns the app's `users` has, which no relation's key may be. */
export const userColumnsOf = (apiStyle: ApiStyle): ReadonlySet<string> =>
  new Set(
    apiStyle === "strapi"
      ? [...LARAVEL_USER_COLUMNS, ...STRAPI_STYLE_USER_COLUMNS]
      : LARAVEL_USER_COLUMNS,
  );
