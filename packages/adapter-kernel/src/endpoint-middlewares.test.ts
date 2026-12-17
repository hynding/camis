import { describe, expect, it } from "vitest";
import type { Endpoint, IrDocument } from "@camis/ir-schema";
import { endpointLeftOut, endpointOnlyMiddlewares } from "./endpoint-middlewares";

const like: Endpoint = {
  name: "ArticleLike",
  contentType: "Article",
  method: "POST",
  path: "/articles/:id/like",
};

describe("endpointOnlyMiddlewares", () => {
  it("names each middleware only endpoints name, once, in name order", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [{ name: "Article", kind: "collection", fields: [] }],
      components: [],
      middlewares: [{ name: "AuditTrail", contentType: "Article" }],
      endpoints: [
        { ...like, middlewares: ["Quota", "AuditTrail"] },
        {
          ...like,
          name: "ArticleShare",
          path: "/articles/:id/share",
          middlewares: ["Brake", "Quota"],
        },
        { ...like, name: "ArticlePing", path: "/ping" },
      ],
    };
    expect(endpointOnlyMiddlewares(doc)).toEqual(["Brake", "Quota"]);
  });
});

describe("endpointLeftOut", () => {
  it("names the guards and middlewares a target leaves out with the route", () => {
    expect(endpointLeftOut(like)).toBe(" is");
    expect(endpointLeftOut({ ...like, maxBodyBytes: 10 })).toBe(
      " and its guards (maxBodyBytes) are",
    );
    expect(endpointLeftOut({ ...like, middlewares: ["Quota"] })).toBe(
      " and its middlewares (Quota) are",
    );
    expect(endpointLeftOut({ ...like, throttle: { perMinute: 1 }, middlewares: ["A", "B"] })).toBe(
      " and its guards (throttle) and middlewares (A, B) are",
    );
  });
});
