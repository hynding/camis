// The `Probe` the CLI uses: one HTTP request to an instance's health path.
import type { Probe } from "./fleet-status";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const reasonOf = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? error.cause.message : error.message;
};

export const httpProbe =
  (fetchImplementation: Fetch = fetch, now: () => number = Date.now): Probe =>
  async ({ url, token, timeoutMs }) => {
    const sentAt = now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImplementation(url, {
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        signal: controller.signal,
        redirect: "manual",
      });
      const text = await response.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: the text is what the status report shows.
      }
      return {
        kind: "answered",
        httpStatus: response.status,
        body,
        elapsedMs: now() - sentAt,
        sentAt,
      };
    } catch (error) {
      return {
        kind: "failed",
        reason: controller.signal.aborted ? `timed out after ${timeoutMs} ms` : reasonOf(error),
        elapsedMs: now() - sentAt,
      };
    } finally {
      clearTimeout(timer);
    }
  };
