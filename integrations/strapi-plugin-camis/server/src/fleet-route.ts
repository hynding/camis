import { performance } from 'node:perf_hooks';
import type { Core } from '@strapi/strapi';
import { fleetHealth, type FleetSettings } from './services/fleet-health';

/** The path every runtime answers the report at; a fleet.json may name another (health.path). */
export const FLEET_HEALTH_PATH = '/api/_fleet/health';

type Context = {
  request: { header: Record<string, string | string[] | undefined> };
  status: number;
  body: unknown;
  set(name: string, value: string): void;
};

const bearer = (ctx: Context): string | undefined => {
  const header = ctx.request.header.authorization;
  return typeof header === 'string' ? /^Bearer (.*)$/i.exec(header)?.[1] : undefined;
};

/** What of a loaded content type or component decides the shape of its data. */
const shape = (schema: Record<string, unknown>) => ({
  kind: schema.kind,
  collectionName: schema.collectionName,
  attributes: schema.attributes,
  options: schema.options,
  pluginOptions: schema.pluginOptions,
});

const contentModel = (strapi: Core.Strapi): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries({ ...strapi.contentTypes, ...strapi.components }).map(([uid, schema]) => [
      uid,
      shape(schema as unknown as Record<string, unknown>),
    ]),
  );

const text = (value: unknown): string | undefined =>
  Array.isArray(value) ? value.join(',') : typeof value === 'string' ? value : undefined;

/** The secrets a token or a session issued by one instance is checked with on another. */
const secrets = (strapi: Core.Strapi): Record<string, string | undefined> => ({
  appKeys: text(strapi.config.get('server.app.keys')),
  jwtSecret: text(strapi.config.get('plugin::users-permissions.jwtSecret')),
  adminJwtSecret: text(strapi.config.get('admin.auth.secret')),
  apiTokenSalt: text(strapi.config.get('admin.apiToken.salt')),
  transferTokenSalt: text(strapi.config.get('admin.transfer.token.salt')),
  encryptionKey: text(strapi.config.get('admin.secrets.encryptionKey')),
});

/** Serves the fleet's health report, with no auth strategy: its bearer is the fleet token. */
export const registerFleetHealth = (strapi: Core.Strapi): void => {
  strapi.server.routes([
    {
      method: 'GET',
      path: FLEET_HEALTH_PATH,
      handler: async (ctx: Context) => {
        const answer = await fleetHealth({
          settings: strapi.config.get('plugin::camis.fleet') as FleetSettings,
          bearer: bearer(ctx),
          now: () => new Date(),
          clock: () => performance.now(),
          database: {
            client: String(strapi.db.config.connection.client),
            ping: () => strapi.db.connection.raw('select 1'),
          },
          version: String(strapi.config.get('info.strapi')),
          contentModel: contentModel(strapi),
          secrets: secrets(strapi),
        });
        ctx.set('Cache-Control', 'no-store');
        if (answer === undefined) {
          ctx.status = 404;
          ctx.body = { data: null, error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} } };
          return;
        }
        ctx.status = answer.status;
        ctx.body = answer.body;
      },
      config: { auth: false },
    },
  ]);
};
