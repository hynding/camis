import { createServer } from "node:net";

/**
 * For tests only, never imported by the generator. A port for a server a test starts: the one the
 * named variable gives (CAMIS_PHP_SERVE_PORT for PHP's own server, CAMIS_APACHE_PORT for Apache),
 * else one no other process holds.
 */
export const freePort = async (variable: string): Promise<number> => {
  const named = process.env[variable];
  if (named !== undefined) return Number(named);
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === "string") throw new Error("no free port");
  return address.port;
};
