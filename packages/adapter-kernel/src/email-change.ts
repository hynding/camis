import {
  DEFAULT_EMAIL_CHANGE_MINUTES,
  EMAIL_CHANGE_ENDPOINTS,
  EMAIL_CHANGE_MAILS,
  EMAIL_CHANGE_TYPE,
  type CapabilityGap,
  type ContentType,
  type EmailChangeMailKind,
  type IrDocument,
  type MailText,
} from "@camis/ir-schema";
import { PUBLIC_ROLE, type Action, type Grant, type IrBundle, type Role } from "@camis/permissions";

/** What a target's handlers read of accounts.emailChange, its defaults filled in. */
export interface EmailChangeSettings {
  minutes: number;
  mails: Record<EmailChangeMailKind, MailText>;
}

/** The variables every target serving the flow reads: the page a link opens, and an account's turns. */
export const EMAIL_CHANGE_URL_ENV = "CAMIS_EMAIL_CHANGE_URL";
export const EMAIL_CHANGE_PER_HOUR_ENV = "CAMIS_EMAIL_CHANGE_PER_HOUR";

/** The settings, or undefined where the project does not ask, or has no role to grant it to. */
export const emailChangeSettings = ({
  document,
  roles,
}: IrBundle): EmailChangeSettings | undefined => {
  const emailChange = document.accounts?.emailChange;
  if (emailChange === undefined || roles.length === 0) return undefined;
  const { mails = {}, expiresInMinutes = DEFAULT_EMAIL_CHANGE_MINUTES } = emailChange;
  return {
    minutes: expiresInMinutes,
    mails: {
      link: mails.link ?? EMAIL_CHANGE_MAILS.link,
      taken: mails.taken ?? EMAIL_CHANGE_MAILS.taken,
      asked: mails.asked ?? EMAIL_CHANGE_MAILS.asked,
      changed: mails.changed ?? EMAIL_CHANGE_MAILS.changed,
    },
  };
};

const HASH_LENGTH = 64;

const emailChangeType = (user: string, stamp: boolean): ContentType => {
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
    names: { display: "Email change", plural: "EmailChanges", collection: "email_changes" },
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

const ACTIONS: readonly Action[] = ["read", "delete"];

/** A role's grants on the changes: those of every user it may do the same to, else its own. */
const grantsOf = (role: Role, user: string): Grant[] => {
  const every = ACTIONS.filter(
    (action) =>
      role.admin === true &&
      role.grants.some(
        (g) => g.contentType === user && g.condition === undefined && g.actions.includes(action),
      ),
  );
  const own = ACTIONS.filter((action) => !every.includes(action));
  return [
    ...(every.length === 0 ? [] : [{ contentType: EMAIL_CHANGE_TYPE, actions: every }]),
    ...(own.length === 0
      ? []
      : [
          {
            contentType: EMAIL_CHANGE_TYPE,
            actions: own,
            condition: {
              kind: "eq" as const,
              left: { kind: "var" as const, name: "record.ownerId" },
              right: { kind: "var" as const, name: "user.id" },
            },
            assign: { owner: "user.id" as const },
          },
        ]),
  ];
};

const CALLED_SIGNED_IN = EMAIL_CHANGE_ENDPOINTS.filter((e) => e.public !== true).map((e) => e.name);

/**
 * The bundle with what accounts.emailChange adds to the model: the type a pending change is kept
 * as, its endpoints, and the grants of each role but the public one. As IR, so that an adapter
 * makes its table, routes, guards and pages as it does any type's; only the handlers are its own.
 * The same bundle where the project does not ask for it.
 */
export const withEmailChange = (
  bundle: IrBundle,
  /** Whether the row keeps the stamp a target gives an account's credentials. */
  { stamp = false }: { stamp?: boolean } = {},
): IrBundle => {
  const { document, roles } = bundle;
  if (document.accounts?.emailChange === undefined) return bundle;
  const written = { ...document };
  delete written.accounts;
  const user = document.contentTypes.find((ct) => ct.builtin === "user");
  if (user === undefined || roles.length === 0) return { ...bundle, document: written };
  return {
    ...bundle,
    document: {
      ...written,
      contentTypes: [...document.contentTypes, emailChangeType(user.name, stamp)],
      endpoints: [...(document.endpoints ?? []), ...EMAIL_CHANGE_ENDPOINTS],
    },
    roles: roles.map((role) =>
      role.name === PUBLIC_ROLE
        ? role
        : {
            ...role,
            grants: [...role.grants, ...grantsOf(role, user.name)],
            endpoints: [...(role.endpoints ?? []), ...CALLED_SIGNED_IN],
          },
    ),
  };
};

/** The gap of a target that serves no such flow, where the project asks for it. */
export const emailChangeGap = (document: IrDocument, reason: string): CapabilityGap[] =>
  document.accounts?.emailChange === undefined
    ? []
    : [
        {
          feature: "emailChange",
          location: {},
          severity: "downgrade",
          message: `accounts.emailChange is not generated: ${reason}`,
        },
      ];

/** The gap of a project that asks for it and declares no role, on a target that serves it. */
export const emailChangeWithoutRolesGap = ({ document, roles }: IrBundle): CapabilityGap[] =>
  roles.length > 0
    ? []
    : emailChangeGap(
        document,
        "no role is declared, so none may be granted the change of its own address",
      );
