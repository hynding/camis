import { MAX_CHUNK } from '../services/camis-client';

/**
 * config/plugins.(js|ts):
 *   camis: { config: { url: env('CAMIS_URL'), token: env('CAMIS_TRANSFER_TOKEN') } }
 * The token is a CAMIS transfer token (Settings › Transfer Tokens there): push to send, pull to receive.
 *
 * fleet: this deployment's place in a fleet (camis fleet), read from the environment as a CAMIS app
 * reads it: FLEET_INSTANCE, its id in fleet.json; FLEET_GROUP, its database group there; and
 * FLEET_TOKEN, one value across the fleet, which unlocks the detailed health report. A project in
 * no fleet sets none and serves no health report.
 */
export default {
  default: ({ env }: { env: (name: string, fallback: string) => string }) => ({
    url: '',
    token: '',
    chunkSize: 4 * 1024 * 1024,
    fleet: {
      instance: env('FLEET_INSTANCE', ''),
      group: env('FLEET_GROUP', ''),
      token: env('FLEET_TOKEN', ''),
    },
  }),
  validator(config: { url?: unknown; token?: unknown; chunkSize?: unknown; fleet?: unknown }) {
    const fleet = config.fleet as Record<string, unknown> | undefined;
    if (
      typeof fleet !== 'object' ||
      fleet === null ||
      ['instance', 'group', 'token'].some((key) => typeof fleet[key] !== 'string')
    ) {
      throw new Error('camis.fleet must hold instance, group and token, each a string');
    }
    if (typeof config.url !== 'string') throw new Error("camis.url must be a string, the CAMIS app's origin");
    if (config.url !== '' && !/^https?:\/\//.test(config.url))
      throw new Error('camis.url must start with http:// or https://');
    if (typeof config.token !== 'string') throw new Error('camis.token must be a string, a CAMIS transfer token');
    if (typeof config.chunkSize !== 'number' || config.chunkSize < 1024 || config.chunkSize > MAX_CHUNK) {
      throw new Error(`camis.chunkSize must be a number of bytes between 1024 and ${MAX_CHUNK}`);
    }
  },
};
