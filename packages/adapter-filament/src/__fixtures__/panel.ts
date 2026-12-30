import type { IrBundle } from "@camis/permissions";
import { embedBundle } from "./embed";

const v = (name: string) => ({ kind: "var", name });
const lit = (value: unknown) => ({ kind: "lit", value });

/** The host's Test gets Unpublish (only while public) and a typed Delete; its users, Deactivate. */
export const withActions = (): IrBundle => {
  const bundle = structuredClone(embedBundle);
  const [user, test] = bundle.document.contentTypes as unknown as Record<string, unknown>[];
  user!.builtin = undefined;
  delete user!.builtin;
  user!.fields = [
    { type: "string", name: "name" },
    { type: "email", name: "email" },
    { type: "enumeration", name: "role", values: ["teacher", "admin"], source: { enum: "Role" } },
  ];
  user!.actions = [
    {
      name: "deactivate",
      label: "Deactivate",
      confirm: "They can no longer sign in.",
      color: "danger",
      allowWhen: {
        kind: "and",
        args: [
          { kind: "ne", left: v("record.id"), right: v("user.id") },
          { kind: "ne", left: v("record.role"), right: lit("admin") },
        ],
      },
      handler: "DeactivateUser",
    },
    {
      name: "deleteAccount",
      label: "Delete account",
      requires: "delete",
      confirmWith: "email",
      color: "danger",
      handler: "DeleteAccount",
    },
    {
      name: "changeRole",
      label: "Change role",
      input: [
        {
          type: "enumeration",
          name: "role",
          values: ["teacher", "admin"],
          required: true,
          source: { enum: "Role", allowedBy: "selfAssignableValues" },
        },
      ],
      handler: "ChangeRole",
    },
    {
      name: "resendVerification",
      label: "Resend verification",
      limit: { max: 6, perMinutes: 1 },
      handler: "ResendVerification",
    },
    {
      name: "moveSchool",
      label: "Move school",
      input: [{ type: "string", name: "school", required: true, label: "School" }],
      choices: { school: "Schools" },
      handler: "MoveSchool",
    },
  ];
  test!.actions = [
    {
      name: "unpublish",
      label: "Unpublish",
      bulk: true,
      allowWhen: { kind: "eq", left: v("record.visibility"), right: lit("public") },
      handler: "UnpublishTest",
    },
  ];
  bundle.roles[0]!.grants.push({ contentType: "User", actions: ["read", "update", "delete"] });
  return bundle;
};

/** The admin's public-test list: author, question count, newest first, filters, no editing. */
export const withList = (): IrBundle => {
  const bundle = structuredClone(embedBundle);
  const test = bundle.document.contentTypes[1] as unknown as Record<string, unknown>;
  test.options = { softDelete: true };
  test.list = {
    columns: [
      { path: "title", searchable: true, sortable: true },
      { path: "author.name", label: "Author", searchable: true },
      { count: "questions", label: "Questions" },
      { path: "visibility", format: "badge" },
      { path: "createdAt", label: "Created", format: "since", sortable: true },
    ],
    sort: { by: "createdAt", direction: "desc" },
    scope: {
      kind: "eq",
      left: { kind: "var", name: "record.visibility" },
      right: { kind: "lit", value: "public" },
    },
    filters: [
      { name: "visibility", field: "visibility" },
      { name: "trashed", kind: "trashed" },
      { name: "recent", label: "This week", query: "RecentTests" },
      { name: "kind", label: "Kind", query: "TestKind", options: { quiz: "Quiz", exam: "Exam" } },
    ],
    perPage: 20,
    readOnly: true,
  };
  return bundle;
};
