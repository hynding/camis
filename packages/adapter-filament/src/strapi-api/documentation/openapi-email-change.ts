import { EMAIL_CHANGE_ENDPOINTS } from "@camis/ir-schema";

const JSON_SCHEMA = "https://json-schema.org/draft/2020-12/schema";
const string = { type: "string" };
const EXPIRES_AT = { type: "string", format: "date-time" };

const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const json = (schema: Record<string, unknown>) => ({
  content: { "application/json": { schema: { $schema: JSON_SCHEMA, ...schema } } },
});

const RESPONSES = {
  "400": { description: "Bad request" },
  "401": { description: "Unauthorized" },
  "403": { description: "Forbidden" },
  "404": { description: "Not found" },
  "413": { description: "Payload too large" },
  "415": { description: "Unsupported media type" },
  "429": { description: "Too many requests" },
  "500": { description: "Internal server error" },
  "503": { description: "Service unavailable" },
};

const SENT = { email: string, expiresAt: EXPIRES_AT };
const DESCRIBED: Record<
  (typeof EMAIL_CHANGE_ENDPOINTS)[number]["name"],
  { summary: string; body?: Record<string, unknown>; answer: Record<string, unknown> }
> = {
  RequestEmailChange: {
    summary: "Mail a link that changes the account's address to the new address",
    body: { email: string, password: string },
    answer: SENT,
  },
  ResendEmailChange: {
    summary: "Mail another link for the change of address that waits",
    answer: SENT,
  },
  ConfirmEmailChange: {
    summary: "Change the address by the code of a mailed link, which ends every session",
    body: { token: string },
    answer: { email: string },
  },
};

/** The routes of an account's change of address, which are camis's own and no plugin of Strapi's. */
export const emailChangePaths = (): Record<string, unknown> =>
  Object.fromEntries(
    EMAIL_CHANGE_ENDPOINTS.map((endpoint) => {
      const { summary, body, answer } = DESCRIBED[endpoint.name]!;
      return [
        endpoint.path,
        {
          post: {
            operationId: `email-change/post/${endpoint.path.slice(1).replace(/[/-]/g, "_")}`,
            summary,
            parameters: [],
            ...(endpoint.public === true ? { security: [] } : {}),
            ...(body === undefined ? {} : { requestBody: json(object(body)) }),
            responses: {
              "200": { description: "OK", ...json(object({ data: object(answer) })) },
              ...RESPONSES,
            },
            tags: ["email-change"],
          },
        },
      ];
    }),
  );
