import { describe, expect, it } from "vitest";
import { EMAIL_CHANGE_ENDPOINTS, EMAIL_CHANGE_MAILS } from "./accounts";
import { irDocument } from "./document";

const user = {
  name: "User",
  kind: "collection",
  builtin: "user",
  fields: [{ type: "string", name: "username" }],
};
const note = { name: "Note", kind: "collection", fields: [{ type: "string", name: "title" }] };

const document = (emailChange: unknown, rest: Record<string, unknown> = {}) =>
  irDocument.safeParse({
    version: 1,
    contentTypes: [user, note],
    components: [],
    accounts: { emailChange },
    ...rest,
  });
const codes = (result: ReturnType<typeof document>): unknown[] =>
  result.success
    ? []
    : result.error.issues.map((i) => ("params" in i ? i.params?.irCode : undefined) ?? i.code);

describe("accounts.emailChange", () => {
  it("is off unless stated", () => {
    const parsed = irDocument.parse({ version: 1, contentTypes: [user], components: [] });
    expect(parsed).not.toHaveProperty("accounts");
  });

  it("needs nothing but to be stated", () => {
    const parsed = document({});
    expect(parsed.success && parsed.data.accounts).toEqual({ emailChange: {} });
  });

  it("takes an expiry of 5 minutes to a day", () => {
    for (const minutes of [5, 30, 1440])
      expect(document({ expiresInMinutes: minutes }).success).toBe(true);
    for (const minutes of [4, 1441, 7.5, "30"])
      expect(document({ expiresInMinutes: minutes }).success).toBe(false);
  });

  it("refuses a setting it does not know, which would silently do nothing", () => {
    expect(document({ expiresIn: 30 }).success).toBe(false);
    expect(document({ mails: { links: { subject: "a", text: "b" } } }).success).toBe(false);
  });

  it("needs the built-in User", () => {
    expect(codes(document({}, { contentTypes: [note] }))).toEqual(["email_change_without_user"]);
  });

  it("refuses a document that uses a name of the flow", () => {
    const endpoint = { contentType: "Note", method: "POST", path: "/x" };
    expect(
      codes(document({}, { contentTypes: [user, note, { ...note, name: "EmailChange" }] })),
    ).toEqual(["email_change_name_taken"]);
    for (const name of EMAIL_CHANGE_ENDPOINTS.map((e) => e.name))
      expect(codes(document({}, { endpoints: [{ ...endpoint, name }] }))).toEqual([
        "email_change_name_taken",
      ]);
    expect(
      codes(document({}, { schedules: [{ name: "ConfirmEmailChange", cron: "0 * * * *" }] })),
    ).toEqual(["email_change_name_taken"]);
    expect(
      codes(
        document(
          {},
          { endpoints: [{ ...endpoint, name: "Mine", middlewares: ["ResendEmailChange"] }] },
        ),
      ),
    ).toEqual(["email_change_name_taken"]);
  });

  it.each(["EmailChangeSent", "EmailChangeConfirmed"])(
    "refuses a type named %s, as its answers are on GraphQL",
    (name) => {
      expect(codes(document({}, { contentTypes: [user, { ...note, name }] }))).toEqual([
        "email_change_name_taken",
      ]);
    },
  );

  it("refuses a type or a component kept in the table of the waiting changes", () => {
    const names = { collection: "email_changes" };
    expect(codes(document({}, { contentTypes: [user, { ...note, names }] }))).toEqual([
      "email_change_name_taken",
    ]);
    expect(codes(document({}, { components: [{ ...note, kind: undefined, names }] }))).toEqual([
      "email_change_name_taken",
    ]);
  });

  it("refuses an endpoint on a route of the flow, a parameter's included", () => {
    const at = (path: string, method = "POST") =>
      codes(document({}, { endpoints: [{ name: "Mine", contentType: "Note", method, path }] }));
    expect(at("/account/email-change")).toEqual(["email_change_name_taken"]);
    expect(at("/account/email-change/confirm")).toEqual(["email_change_name_taken"]);
    expect(at("/account/:what")).toEqual(["email_change_name_taken"]);
    expect(at("/account/email-change", "GET")).toEqual([]);
    expect(at("/account/other")).toEqual([]);
  });

  it("takes those names in a document that does not ask for it", () => {
    const parsed = irDocument.safeParse({
      version: 1,
      contentTypes: [user, { ...note, name: "EmailChange" }],
      components: [],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("accounts.emailChange.mails", () => {
  const mail = (kind: string, subject: string, text: string) =>
    codes(document({ mails: { [kind]: { subject, text } } }));

  it("has default texts that pass its own rules", () => {
    for (const [kind, { subject, text }] of Object.entries(EMAIL_CHANGE_MAILS))
      expect(mail(kind, subject, text)).toEqual([]);
  });

  it("wants the link in the one mail that proves the address, and in no other", () => {
    expect(mail("link", "Confirm", "Open {{url}}")).toEqual([]);
    expect(mail("link", "Confirm", "Open it")).toEqual(["email_change_mail_link"]);
    for (const kind of ["taken", "asked", "changed"])
      expect(mail(kind, "Hello", "See {{url}}")).toEqual(["email_change_mail_placeholder"]);
  });

  it("refuses a name a mail does not hold, so taken cannot say what was asked", () => {
    expect(mail("taken", "Hello", "Asked for {{newEmail}}")).toEqual([
      "email_change_mail_placeholder",
    ]);
    expect(mail("asked", "Hello", "To {{newEmail}} in {{minutes}} at {{site}}")).toEqual([]);
    expect(mail("changed", "Hello", "{{minutes}}")).toEqual(["email_change_mail_placeholder"]);
    expect(mail("changed", "Hello", "{{ password }}")).toEqual(["email_change_mail_placeholder"]);
    expect(mail("changed", "Now {{newEmail}}", "Done")).toEqual(["email_change_mail_placeholder"]);
    expect(mail("changed", "At {{site}}", "Done")).toEqual([]);
  });

  it("takes a subject of one line only", () => {
    expect(mail("changed", "Hello\nBcc: a@b.test", "Done")).not.toEqual([]);
    expect(mail("changed", "", "Done")).not.toEqual([]);
    expect(mail("changed", "Hello", "")).not.toEqual([]);
  });
});
