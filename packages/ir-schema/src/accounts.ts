import { z } from "zod";
import type { ContentType } from "./document";
import type { Endpoint } from "./hooks";
import { signUp } from "./sign-up";

/** The type a change of address is kept as while its link is unopened. */
export const EMAIL_CHANGE_TYPE = "EmailChange";

const EMAIL_CHANGE_TABLE = "email_changes";

/** What the flow answers with, by name, where a target's API names its answers. */
export const EMAIL_CHANGE_SENT = "EmailChangeSent";
export const EMAIL_CHANGE_CONFIRMED = "EmailChangeConfirmed";

const BODY_BYTES = 8192;
const CODE_BYTES = 4096;

/** The endpoints of a change of address, beside that type: to ask, to mail the link again, to confirm. */
export const EMAIL_CHANGE_ENDPOINTS: readonly Endpoint[] = [
  {
    name: "RequestEmailChange",
    contentType: EMAIL_CHANGE_TYPE,
    method: "POST",
    path: "/account/email-change",
    throttle: { perMinute: 6 },
    maxBodyBytes: BODY_BYTES,
    accepts: ["application/json"],
  },
  {
    name: "ResendEmailChange",
    contentType: EMAIL_CHANGE_TYPE,
    method: "POST",
    path: "/account/email-change/resend",
    throttle: { perMinute: 6 },
    maxBodyBytes: BODY_BYTES,
  },
  {
    name: "ConfirmEmailChange",
    contentType: EMAIL_CHANGE_TYPE,
    method: "POST",
    path: "/account/email-change/confirm",
    public: true,
    throttle: { perMinute: 10 },
    maxBodyBytes: CODE_BYTES,
    accepts: ["application/json"],
  },
];

const HASH_LENGTH = 64;

/** That type, owned by the project's users; with the stamp a target gives an account's credentials. */
export const emailChangeType = (user: string, stamp: boolean): ContentType => {
  const secret = {
    type: "string" as const,
    required: true,
    private: true,
    writable: false as const,
    maxLength: HASH_LENGTH,
  };
  return {
    name: EMAIL_CHANGE_TYPE,
    kind: "collection",
    names: { display: "Email change", plural: "EmailChanges", collection: EMAIL_CHANGE_TABLE },
    description:
      "An account's change of address, waiting for the link mailed to the new address to be opened. The server alone writes it; its owner reads and cancels it.",
    fields: [
      {
        type: "relation",
        name: "owner",
        relationKind: "manyToOne",
        target: user,
        required: true,
      },
      { type: "email", name: "newEmail", required: true, maxLength: 254, writable: false },
      { ...secret, name: "tokenHash", unique: true, minLength: HASH_LENGTH },
      ...(stamp ? [{ ...secret, name: "accountStamp" }] : []),
      { type: "dateTime", name: "expiresAt", required: true, writable: false },
    ],
    options: { timestamps: true, apiActions: ["list", "read", "delete"] },
  };
};

export interface MailText {
  subject: string;
  /** Plain text: an address in it is never read as markup. */
  text: string;
}

/** The mails of a change of address: `link` and `taken` go to the new one, the others to the old. */
export const EMAIL_CHANGE_MAIL_KINDS = ["link", "taken", "asked", "changed"] as const;
export type EmailChangeMailKind = (typeof EMAIL_CHANGE_MAIL_KINDS)[number];

/** What each mail's text may name, as {{name}}; a subject names the site alone. */
const PLACEHOLDERS: Record<EmailChangeMailKind, readonly string[]> = {
  link: ["site", "url", "minutes"],
  taken: ["site"],
  asked: ["site", "newEmail", "minutes"],
  changed: ["site", "newEmail"],
};
const SUBJECT_PLACEHOLDERS = ["site"];

/** The texts of a project that states none. */
export const EMAIL_CHANGE_MAILS: Readonly<Record<EmailChangeMailKind, MailText>> = {
  link: {
    subject: "Confirm your new address",
    text: `Someone, most likely you, asked to make this the address of an account at {{site}}.

To make the change, open this link within {{minutes}} minutes:

{{url}}

The link works once. If you did not ask for this, ignore this mail: nothing changes.
`,
  },
  taken: {
    subject: "Your address was given for an account change",
    text: `Someone asked to make this the address of an account at {{site}}, but an account already uses this address, so nothing has changed.

If it was you, sign in with this address instead. If not, ignore this mail.
`,
  },
  asked: {
    subject: "A change of your account's address was asked for",
    text: `Someone signed in to your account at {{site}} asked to change its address to {{newEmail}}.

The change happens only if the link sent to that address is opened within {{minutes}} minutes. If this was not you, change your password now: that cancels the change and signs out every other session.
`,
  },
  changed: {
    subject: "Your account's address has changed",
    text: `The address of your account at {{site}} is now {{newEmail}}, and every session was signed out. Mail about the account goes to that address from now on.

If you did not make this change, someone else may hold your account: contact the site's operator.
`,
  },
};

const unknownNames = (text: string, known: readonly string[]): string[] =>
  [...text.matchAll(/\{\{(.*?)\}\}/gs)].map((m) => m[1]!).filter((name) => !known.includes(name));

const mailText = (kind: EmailChangeMailKind) =>
  z
    .object({
      subject: z
        .string()
        .min(1)
        .max(200)
        .refine((s) => !/\p{Cc}/u.test(s), { message: "a mail's subject is one line" }),
      text: z.string().min(1).max(10_000),
    })
    .strict()
    .superRefine((mail, ctx) => {
      const parts = [
        ["subject", SUBJECT_PLACEHOLDERS],
        ["text", PLACEHOLDERS[kind]],
      ] as const;
      for (const [part, known] of parts)
        for (const name of unknownNames(mail[part], known))
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `the ${part} of the "${kind}" mail names {{${name}}}; it may name ${known.map((k) => `{{${k}}}`).join(", ")}`,
            params: { irCode: "email_change_mail_placeholder" },
            path: [part],
          });
      if (kind === "link" && !mail.text.includes("{{url}}"))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'the text of the "link" mail must name {{url}}: nothing else confirms the address',
          params: { irCode: "email_change_mail_link" },
          path: ["text"],
        });
    });

export const DEFAULT_EMAIL_CHANGE_MINUTES = 30;

const emailChange = z
  .object({
    /** How long a link is good. */
    expiresInMinutes: z.number().int().min(5).max(1440).optional(),
    mails: z
      .object({
        link: mailText("link").optional(),
        taken: mailText("taken").optional(),
        asked: mailText("asked").optional(),
        changed: mailText("changed").optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** What a target does for the project's accounts beside signing them in, each part asked for. */
export const accounts = z
  .object({
    /** An account changes its address once a link mailed to the new one is opened. */
    emailChange: emailChange.optional(),
    /** Hand-written code that sees each sign-up before any account is made. */
    signUp: signUp.optional(),
  })
  .strict();
export type Accounts = z.infer<typeof accounts>;
export type EmailChange = z.infer<typeof emailChange>;

/** Whether some request reaches both routes: a parameter stands for any one segment. */
const sameRoute = (a: Endpoint, b: Endpoint): boolean => {
  const [left, right] = [a.path.split("/"), b.path.split("/")];
  return (
    a.method === b.method &&
    left.length === right.length &&
    left.every((s, i) => s === right[i] || s.startsWith(":") || right[i]!.startsWith(":"))
  );
};

interface Named {
  name: string;
  names?: { collection?: string | undefined } | undefined;
}
interface Names {
  contentTypes: readonly (Named & { builtin?: string | undefined })[];
  components: readonly Named[];
  hooks?: readonly { name: string }[] | undefined;
  policies?: readonly { name: string }[] | undefined;
  middlewares?: readonly { name: string }[] | undefined;
  schedules?: readonly { name: string }[] | undefined;
  endpoints?: readonly Endpoint[] | undefined;
}

/** Refuses a document whose change of address has no accounts, or meets the project's own names. */
export const refineEmailChange = (doc: Names, ctx: z.RefinementCtx): void => {
  const refuse = (irCode: string, message: string, path: (string | number)[]): void =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, params: { irCode }, path });
  const taken = (what: string, path: (string | number)[]): void =>
    refuse(
      "email_change_name_taken",
      `${what}, which accounts.emailChange gives a change of address`,
      path,
    );
  if (!doc.contentTypes.some((ct) => ct.builtin === "user"))
    refuse(
      "email_change_without_user",
      "accounts.emailChange changes the address of the built-in User, which the document does not have",
      ["accounts", "emailChange"],
    );
  const ownTypes = [EMAIL_CHANGE_TYPE, EMAIL_CHANGE_SENT, EMAIL_CHANGE_CONFIRMED];
  doc.contentTypes.forEach(({ name }, i) => {
    if (ownTypes.includes(name))
      taken(`content type "${name}" has a name`, ["contentTypes", i, "name"]);
  });
  for (const list of ["contentTypes", "components"] as const)
    doc[list].forEach(({ name, names }, i) => {
      if (names?.collection === EMAIL_CHANGE_TABLE)
        taken(`"${name}" is kept in the table "${EMAIL_CHANGE_TABLE}"`, [
          list,
          i,
          "names",
          "collection",
        ]);
    });
  const names = new Set(EMAIL_CHANGE_ENDPOINTS.map((e) => e.name));
  for (const list of ["hooks", "policies", "middlewares", "schedules", "endpoints"] as const)
    (doc[list] ?? []).forEach(({ name }, i) => {
      if (names.has(name)) taken(`"${name}" is a name`, [list, i, "name"]);
    });
  (doc.endpoints ?? []).forEach((e, i) => {
    (e.middlewares ?? []).forEach((name, j) => {
      if (names.has(name)) taken(`"${name}" is a name`, ["endpoints", i, "middlewares", j]);
    });
    if (EMAIL_CHANGE_ENDPOINTS.some((own) => sameRoute(own, e)))
      taken(`endpoint "${e.name}" answers ${e.method} ${e.path}, a route`, [
        "endpoints",
        i,
        "path",
      ]);
  });
};
