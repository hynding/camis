import type { EmailChangeMailKind } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";

/** Who sends a step's request: a guest, or an account of the scenario with its last session. */
export type EmailChangeCaller = string;

export interface EmailChangeStep {
  as?: EmailChangeCaller;
  method: "GET" | "POST" | "DELETE";
  /** Under /api. {{name}} stands for a value an earlier step kept, here and in the body. */
  path: string;
  body?: unknown;
  /** The status answered, or each a target may answer where its types differ. */
  status: number | readonly number[];
  /** The members the answer has: `error.message` for a refusal's; "*" for a string, whatever it is. */
  answer?: Readonly<Record<string, unknown>>;
  /** The members it has not. */
  absent?: readonly string[];
  /** The mails the step sends, no others; `about` is an address its text names. None unless stated. */
  mails?: readonly { to: string; kind: EmailChangeMailKind; about?: string }[];
  /** Keeps the code of the link mailed under a name. */
  keepCode?: string;
  /** Keeps the documentId of the first entry answered under a name. */
  keepId?: string;
  /** The account the session answered becomes the last one of. */
  signsIn?: EmailChangeCaller;
  /** Makes every pending change of the caller's expired before the request. */
  expiresFirst?: EmailChangeCaller;
}

/** Requests in order, from accounts of its own: each `<name>@camis.test`, username `<name>`. */
export interface EmailChangeScenario {
  name: string;
  accounts: readonly string[];
  steps: readonly EmailChangeStep[];
}

export const EMAIL_CHANGE_PASSWORD = "Passw0rd!camis";

/** The project the scenarios run on: accounts, a type of theirs, and an admin role over both. */
export const EMAIL_CHANGE_VECTORS_BUNDLE: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [
          { type: "string", name: "username" },
          { type: "email", name: "email" },
        ],
      },
      { name: "Note", kind: "collection", fields: [{ type: "string", name: "title" }] },
    ],
    components: [],
    accounts: { emailChange: {} },
  },
  roles: [
    { name: "public", grants: [{ contentType: "Note", actions: ["read"] }] },
    { name: "authenticated", grants: [{ contentType: "Note", actions: ["create", "read"] }] },
    {
      name: "manager",
      admin: true,
      grants: [
        { contentType: "User", actions: ["create", "read", "update", "delete"] },
        { contentType: "Note", actions: ["create", "read", "update", "delete"] },
      ],
    },
  ],
  defaultRole: "authenticated",
};

const OTHER_PASSWORD = "An0ther!camis";

/** The page the scenarios' links open, as CAMIS_EMAIL_CHANGE_URL. */
export const EMAIL_CHANGE_VECTORS_URL = "https://site.camis.test/account/confirm";

const ASK = "/account/email-change";
const RESEND = "/account/email-change/resend";
const CONFIRM = "/account/email-change/confirm";
const PENDING = "/email-changes?fields[0]=newEmail&fields[1]=expiresAt";

const REFUSED = {
  data: null,
  "error.status": 400,
  "error.name": "ValidationError",
  "error.message": "This link is not valid, or has expired",
  "error.details": {},
};
const WRONG_PASSWORD = {
  data: null,
  "error.name": "ValidationError",
  "error.message": "The provided current password is invalid",
};
const FORBIDDEN = { data: null, "error.name": "ForbiddenError", "error.message": "Forbidden" };
const NOTHING_WAITS = {
  data: null,
  "error.name": "NotFoundError",
  "error.message": "No change of address is waiting",
};
const LIMITED = {
  data: null,
  "error.name": "RateLimitError",
  "error.message": "Too many requests, please try again later.",
};
const onEmail = (message: string) => ({
  data: null,
  "error.status": 400,
  "error.name": "ValidationError",
  "error.message": message,
  "error.details": { errors: [{ path: ["email"], message, name: "ValidationError" }] },
});
const BAD_ADDRESS = onEmail(
  "email must be a valid email in ASCII, an international domain in its xn-- form",
);

const pending = (email: string) => ({ "data.email": email, "data.expiresAt": "*" });

const mailbox = (name: string): string => `${name}@camis.test`;

const ask = (
  as: string,
  email: string,
  keepCode?: string,
  from: string = mailbox(as),
): EmailChangeStep => ({
  as,
  method: "POST",
  path: ASK,
  body: { email, password: EMAIL_CHANGE_PASSWORD },
  status: 200,
  answer: pending(email),
  mails: [
    { to: email, kind: "link" },
    { to: from, kind: "asked", about: email },
  ],
  ...(keepCode === undefined ? {} : { keepCode }),
});
const asks = (
  as: string,
  body: unknown,
  status: number,
  answer: Record<string, unknown>,
): EmailChangeStep => ({ as, method: "POST", path: ASK, body, status, answer });
const confirm = (token: unknown, email: string, old: string): EmailChangeStep => ({
  method: "POST",
  path: CONFIRM,
  body: { token },
  status: 200,
  answer: { data: { email } },
  mails: [{ to: old, kind: "changed", about: email }],
});
const refused = (body: unknown): EmailChangeStep => ({
  method: "POST",
  path: CONFIRM,
  body,
  status: 400,
  answer: REFUSED,
});
const lists = (as: string, ...emails: string[]): EmailChangeStep => ({
  as,
  method: "GET",
  path: PENDING,
  status: 200,
  answer: {
    "data.length": emails.length,
    ...Object.fromEntries(emails.map((email, i) => [`data.${i}.newEmail`, email])),
  },
});
const signIn = (account: string, identifier: string, status: 200 | 400): EmailChangeStep => ({
  method: "POST",
  path: "/auth/local",
  body: { identifier, password: EMAIL_CHANGE_PASSWORD },
  status,
  ...(status === 200 ? { signsIn: account } : {}),
});

/**
 * What a target answers to a change of address, and whom it mails: requests in order, which each
 * target's job sends over HTTP to a generated project (phase 118).
 */
export const EMAIL_CHANGE_VECTORS: readonly EmailChangeScenario[] = [
  {
    name: "a change is asked for, looked up and confirmed",
    accounts: ["ada"],
    steps: [
      lists("ada"),
      ask("ada", "ada.new@camis.test", "code"),
      lists("ada", "ada.new@camis.test"),
      {
        as: "ada",
        method: "GET",
        path: "/users/me",
        status: 200,
        answer: { email: mailbox("ada") },
      },
      confirm("{{code}}", "ada.new@camis.test", mailbox("ada")),
      // Every session has ended, and the old address signs in no more.
      { as: "ada", method: "GET", path: "/users/me", status: 401 },
      signIn("ada", mailbox("ada"), 400),
      signIn("ada", "ada.new@camis.test", 200),
      lists("ada"),
      // Once only.
      refused({ token: "{{code}}" }),
    ],
  },
  {
    name: "an address is kept in lower case",
    accounts: ["bob"],
    steps: [
      {
        ...ask("bob", "bob.new@camis.test", "code"),
        body: { email: "Bob.New@CAMIS.test", password: EMAIL_CHANGE_PASSWORD },
      },
      confirm("{{code}}", "bob.new@camis.test", mailbox("bob")),
    ],
  },
  {
    name: "a username that is the old address moves with it",
    accounts: ["cleo@camis.test"],
    steps: [
      ask("cleo@camis.test", "cleo.new@camis.test", "code", "cleo@camis.test"),
      confirm("{{code}}", "cleo.new@camis.test", "cleo@camis.test"),
      signIn("cleo@camis.test", "cleo@camis.test", 400),
      signIn("cleo@camis.test", "cleo.new@camis.test", 200),
      {
        as: "cleo@camis.test",
        method: "GET",
        path: "/users/me",
        status: 200,
        answer: { username: "cleo.new@camis.test", email: "cleo.new@camis.test" },
      },
    ],
  },
  {
    name: "the link is mailed again with another code, and the old address is not told again",
    accounts: ["dina"],
    steps: [
      { as: "dina", method: "POST", path: RESEND, status: 404, answer: NOTHING_WAITS },
      ask("dina", "dina.new@camis.test", "first"),
      {
        as: "dina",
        method: "POST",
        path: RESEND,
        status: 200,
        answer: pending("dina.new@camis.test"),
        mails: [{ to: "dina.new@camis.test", kind: "link" }],
        keepCode: "second",
      },
      lists("dina", "dina.new@camis.test"),
      refused({ token: "{{first}}" }),
      confirm("{{second}}", "dina.new@camis.test", mailbox("dina")),
    ],
  },
  {
    name: "a newer change replaces the older one",
    accounts: ["emil"],
    steps: [
      ask("emil", "emil.one@camis.test", "first"),
      ask("emil", "emil.two@camis.test", "second"),
      lists("emil", "emil.two@camis.test"),
      refused({ token: "{{first}}" }),
      confirm("{{second}}", "emil.two@camis.test", mailbox("emil")),
    ],
  },
  {
    name: "only a signed-in account asks",
    accounts: [],
    steps: [
      {
        method: "POST",
        path: ASK,
        body: { email: "x@camis.test", password: EMAIL_CHANGE_PASSWORD },
        status: 403,
        answer: FORBIDDEN,
      },
      { method: "POST", path: RESEND, status: 403, answer: FORBIDDEN },
      { method: "GET", path: PENDING, status: 403, answer: FORBIDDEN },
    ],
  },
  {
    name: "an address that is none is refused, and takes no turn",
    accounts: ["fay"],
    steps: [
      ...[
        "",
        "fay",
        "fay@localhost",
        '"fay"@camis.test',
        "fay@[127.0.0.1]",
        "f\u00e4y@camis.test",
        "\u212aay@camis.test",
        "fay@camis.test\nBcc: x@camis.test",
        " fay.new@camis.test",
        ["fay.new@camis.test"],
        null,
      ].map((email) => asks("fay", { email, password: EMAIL_CHANGE_PASSWORD }, 400, BAD_ADDRESS)),
      asks("fay", {}, 400, BAD_ADDRESS),
      ask("fay", "fay.new@camis.test"),
    ],
  },
  {
    name: "an account's own address is no change",
    accounts: ["gus"],
    steps: [
      asks(
        "gus",
        { email: "GUS@camis.test", password: EMAIL_CHANGE_PASSWORD },
        400,
        onEmail("email is the account's address already"),
      ),
      lists("gus"),
    ],
  },
  {
    name: "wrong passwords take the account's turns, and so do resends",
    accounts: ["hana", "ivo"],
    steps: [
      ...["wrong", "", undefined, 12345, "x".repeat(4097)].map((password) =>
        asks("hana", { email: "hana.new@camis.test", password }, 400, WRONG_PASSWORD),
      ),
      asks("hana", { email: "hana.new@camis.test", password: EMAIL_CHANGE_PASSWORD }, 429, LIMITED),
      { as: "hana", method: "POST", path: RESEND, status: 429, answer: LIMITED },
      asks("hana", { email: "hana", password: EMAIL_CHANGE_PASSWORD }, 400, BAD_ADDRESS),
      lists("hana"),
      // Another account's turns are its own.
      ask("ivo", "ivo.new@camis.test"),
    ],
  },
  {
    name: "an address another account has is answered as a free one, and sent no link",
    accounts: ["jana", "kim"],
    steps: [
      {
        ...ask("jana", mailbox("kim")),
        mails: [
          { to: mailbox("kim"), kind: "taken" },
          { to: mailbox("jana"), kind: "asked", about: mailbox("kim") },
        ],
      },
      lists("jana", mailbox("kim")),
      {
        as: "jana",
        method: "POST",
        path: RESEND,
        status: 200,
        answer: pending(mailbox("kim")),
        mails: [{ to: mailbox("kim"), kind: "taken" }],
      },
      lists("kim"),
    ],
  },
  {
    name: "a username that is the address takes it too",
    accounts: ["lena", "milo@camis.test"],
    steps: [
      {
        ...ask("lena", "milo@camis.test"),
        mails: [
          { to: "milo@camis.test", kind: "taken" },
          { to: mailbox("lena"), kind: "asked", about: "milo@camis.test" },
        ],
      },
    ],
  },
  {
    name: "an address taken since is refused as any other code",
    accounts: ["nora", "omar"],
    steps: [
      ask("nora", "wanted@camis.test", "nora"),
      ask("omar", "wanted@camis.test", "omar"),
      confirm("{{nora}}", "wanted@camis.test", mailbox("nora")),
      refused({ token: "{{omar}}" }),
      lists("omar"),
      {
        as: "omar",
        method: "GET",
        path: "/users/me",
        status: 200,
        answer: { email: mailbox("omar") },
      },
    ],
  },
  {
    name: "a change of password ends it",
    accounts: ["pia"],
    steps: [
      ask("pia", "pia.new@camis.test", "code"),
      {
        as: "pia",
        method: "POST",
        path: "/auth/change-password",
        body: {
          currentPassword: EMAIL_CHANGE_PASSWORD,
          password: OTHER_PASSWORD,
          passwordConfirmation: OTHER_PASSWORD,
        },
        status: 200,
        signsIn: "pia",
      },
      lists("pia"),
      { as: "pia", method: "POST", path: RESEND, status: 404, answer: NOTHING_WAITS },
      refused({ token: "{{code}}" }),
    ],
  },
  {
    name: "its owner cancels it, and no one else reads or cancels it",
    accounts: ["quin", "rosa"],
    steps: [
      ask("quin", "quin.new@camis.test", "code"),
      { ...lists("quin", "quin.new@camis.test"), keepId: "id" },
      lists("rosa"),
      { as: "rosa", method: "GET", path: "/email-changes/{{id}}", status: 404 },
      // As each target answers for a row of any type that its caller may not see; it stays.
      { as: "rosa", method: "DELETE", path: "/email-changes/{{id}}", status: [404, 204] },
      lists("quin", "quin.new@camis.test"),
      { as: "quin", method: "DELETE", path: "/email-changes/{{id}}", status: 204 },
      lists("quin"),
      { as: "quin", method: "POST", path: RESEND, status: 404, answer: NOTHING_WAITS },
      refused({ token: "{{code}}" }),
    ],
  },
  {
    name: "it expires",
    accounts: ["sten"],
    steps: [
      ask("sten", "sten.new@camis.test", "code"),
      { ...refused({ token: "{{code}}" }), expiresFirst: "sten" },
      ask("sten", "sten.two@camis.test"),
      {
        as: "sten",
        method: "POST",
        path: RESEND,
        status: 404,
        answer: NOTHING_WAITS,
        expiresFirst: "sten",
      },
    ],
  },
  {
    name: "a code that is none is refused as a used one",
    accounts: [],
    steps: [
      refused({}),
      refused({ token: null }),
      refused({ token: "" }),
      refused({ token: 12345 }),
      refused({ token: ["A".repeat(43)] }),
      refused({ token: { $ne: "" } }),
      refused({ token: "A".repeat(42) }),
      refused({ token: `${"A".repeat(43)}\n` }),
      refused({ token: "A".repeat(43) }),
    ],
  },
  {
    name: "neither the hash nor the owner's credentials are in an answer",
    accounts: ["tess"],
    steps: [
      ask("tess", "tess.new@camis.test"),
      {
        as: "tess",
        method: "GET",
        path: "/email-changes",
        status: 200,
        answer: {
          "data.length": 1,
          "data.0.newEmail": "tess.new@camis.test",
        },
        absent: ["data.0.tokenHash", "data.0.accountStamp", "data.0.owner"],
      },
    ],
  },
];
