import { describe, expect, it } from "vitest";
import { httpProbe } from "./http-probe";

const clock = (times: number[]) => () => times.shift() ?? 0;

describe("httpProbe", () => {
  it("asks with the fleet token and times the answer", async () => {
    const asked: { url: string; authorization: string | null }[] = [];
    const probe = httpProbe(
      async (input, init) => {
        asked.push({
          url: String(input),
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return Response.json({ fleet: 1 }, { status: 503 });
      },
      clock([1000, 1120]),
    );
    expect(await probe({ url: "https://a.example.com/h", token: "s3cret", timeoutMs: 50 })).toEqual(
      { kind: "answered", httpStatus: 503, body: { fleet: 1 }, elapsedMs: 120, sentAt: 1000 },
    );
    expect(asked).toEqual([{ url: "https://a.example.com/h", authorization: "Bearer s3cret" }]);
  });

  it("sends no credential without a token, and keeps a body that is not JSON as text", async () => {
    let authorization: string | null = "unset";
    const probe = httpProbe(
      async (_input, init) => {
        authorization = new Headers(init?.headers).get("authorization");
        return new Response("<html>", { status: 404 });
      },
      clock([0, 10]),
    );
    expect(
      await probe({ url: "https://a.example.com/h", token: undefined, timeoutMs: 50 }),
    ).toMatchObject({ kind: "answered", httpStatus: 404, body: "<html>" });
    expect(authorization).toBeNull();
  });

  it("says timed out for an instance that does not answer in time", async () => {
    const probe = httpProbe(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      clock([0, 20]),
    );
    expect(
      await probe({ url: "https://a.example.com/h", token: undefined, timeoutMs: 20 }),
    ).toEqual({ kind: "failed", reason: "timed out after 20 ms", elapsedMs: 20 });
  });

  it("gives the reason of a connection that failed", async () => {
    const probe = httpProbe(
      async () => {
        throw new TypeError("fetch failed", {
          cause: new Error("connect ECONNREFUSED 127.0.0.1:1"),
        });
      },
      clock([0, 3]),
    );
    expect(await probe({ url: "http://127.0.0.1:1/h", token: undefined, timeoutMs: 20 })).toEqual({
      kind: "failed",
      reason: "connect ECONNREFUSED 127.0.0.1:1",
      elapsedMs: 3,
    });
  });
});
