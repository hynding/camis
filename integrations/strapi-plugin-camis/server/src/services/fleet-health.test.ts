import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fleetHealth, type FleetFacts } from './fleet-health';

/** The health report every runtime answers, as camis's own tests read it. */
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../../../packages/fleet/fixtures/health/${name}.json`, import.meta.url), 'utf8'),
  );

const facts = (over: Partial<FleetFacts> = {}): FleetFacts => ({
  settings: { instance: 'vpc', group: 'b', token: 's3cret' },
  bearer: undefined,
  now: () => new Date('2027-01-01T10:00:00.000Z'),
  clock: (() => {
    const times = [100, 103.4];
    return () => times.shift() ?? 0;
  })(),
  database: { client: 'postgres', ping: async () => {} },
  version: '5.63.0',
  contentModel: { 'api::article.article': { attributes: { title: { type: 'string' } } } },
  secrets: {
    appKeys: 'a,b',
    jwtSecret: 'jwt',
    adminJwtSecret: 'admin',
    apiTokenSalt: '',
    transferTokenSalt: undefined,
  },
  ...over,
});

const fingerprint = (secret: string): string =>
  createHmac('sha256', 's3cret').update(secret).digest('hex').slice(0, 16);

describe('the fleet health report', () => {
  it('is not served by a project that is in no fleet', async () => {
    expect(await fleetHealth(facts({ settings: { instance: '', group: 'b', token: '' } }))).toBeUndefined();
    expect(await fleetHealth(facts({ settings: { instance: 'vpc', group: '', token: '' } }))).toBeUndefined();
  });

  it('gives anyone the short report, in the shape every runtime answers', async () => {
    const answer = await fleetHealth(facts());
    expect(answer).toEqual({
      status: 200,
      body: {
        fleet: 1,
        instance: 'vpc',
        group: 'b',
        runtime: 'strapi',
        status: 'ok',
        time: '2027-01-01T10:00:00.000Z',
      },
    });
    expect(Object.keys(answer!.body)).toEqual(Object.keys(fixture('public')));
  });

  it('adds what doctor compares for the fleet token, a fingerprint of each secret and never a value', async () => {
    const answer = await fleetHealth(facts({ bearer: 's3cret' }));
    expect(Object.keys(answer!.body)).toEqual(Object.keys(fixture('detailed')));
    expect(answer!.body).toMatchObject({
      version: '5.63.0',
      database: { client: 'pgsql', reachable: true, latencyMs: 3 },
      readOnly: false,
      secrets: {
        appKeys: fingerprint('a,b'),
        jwtSecret: fingerprint('jwt'),
        adminJwtSecret: fingerprint('admin'),
        apiTokenSalt: null,
        transferTokenSalt: null,
      },
    });
    expect(answer!.body.schemaHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(answer!.body)).not.toContain('admin"');
  });

  it('gives any other bearer the short report, and no detailed one when no token is set', async () => {
    const wrong = await fleetHealth(facts({ bearer: 'wrong' }));
    expect(Object.keys(wrong!.body)).toEqual(Object.keys(fixture('public')));
    const unset = await fleetHealth(facts({ settings: { instance: 'vpc', group: 'b', token: '' }, bearer: '' }));
    expect(Object.keys(unset!.body)).toEqual(Object.keys(fixture('public')));
  });

  it('is degraded and 503 when the database is out of reach', async () => {
    const answer = await fleetHealth(
      facts({
        bearer: 's3cret',
        database: {
          client: 'mysql2',
          ping: async () => {
            throw new Error('connect ECONNREFUSED 10.0.0.5:3306');
          },
        },
      }),
    );
    expect(answer!.status).toBe(503);
    expect(answer!.body).toMatchObject({
      status: 'degraded',
      database: { client: 'mysql', reachable: false, latencyMs: null },
    });
    expect(JSON.stringify(answer!.body)).not.toContain('10.0.0.5');
  });

  it('hashes the content model the same whatever order its types and keys come in', async () => {
    const hash = async (contentModel: FleetFacts['contentModel']): Promise<unknown> =>
      (await fleetHealth(facts({ bearer: 's3cret', contentModel })))!.body.schemaHash;
    const a = { kind: 'collectionType', attributes: { title: { type: 'string' }, body: { type: 'text' } } };
    const b = { attributes: { body: { type: 'text' }, title: { type: 'string' } }, kind: 'collectionType' };
    expect(await hash({ 'api::a.a': a, 'api::b.b': a })).toBe(await hash({ 'api::b.b': b, 'api::a.a': b }));
    expect(await hash({ 'api::a.a': a })).not.toBe(
      await hash({ 'api::a.a': { ...a, attributes: { title: { type: 'text' } } } }),
    );
  });

  it('names sqlite, mysql and pgsql as camis does, whatever the driver is called', async () => {
    const client = async (name: string): Promise<unknown> =>
      (
        (await fleetHealth(facts({ bearer: 's3cret', database: { client: name, ping: async () => {} } })))!.body
          .database as { client: string }
      ).client;
    expect(await Promise.all(['sqlite', 'better-sqlite3', 'mysql', 'mysql2', 'postgres', 'pg'].map(client))).toEqual([
      'sqlite',
      'sqlite',
      'mysql',
      'mysql',
      'pgsql',
      'pgsql',
    ]);
  });
});
