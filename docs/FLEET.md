# Fleets: one project, several deployed instances

A **fleet** is every deployed instance of one project: a camis app on a shared host, a Strapi on a
home server, another on a VPC. camis describes the fleet in one file, asks every instance how it
is, and generates the router that sends each request to the first healthy instance.

What exists today (PLAN Phases 146 and 147): the manifest, the health report on camis and Strapi,
`camis fleet status`, `camis fleet doctor`, and the Cloudflare Worker router. What does not exist
yet: sync between databases, the write lease that lets writes follow a failover, the in-code
router, and the strapi-php health report. Until sync exists, instances that do not share a
database hold different data unless something else keeps them equal, so a fleet with more than
one database group is for reads you can afford to be stale.

## fleet.json

In the project's repository. The order of `instances` is the priority order. No secrets.

```json
{
  "project": "sitlab",
  "router": { "kind": "cloudflare-worker", "host": "cms.example.com" },
  "health": { "path": "/api/_fleet/health", "probeMinutes": 1, "failureThreshold": 3, "openSeconds": 30 },
  "groups": {
    "a": { "database": "mysql" },
    "b": { "database": "pgsql" }
  },
  "instances": [
    { "id": "dreamhost", "runtime": "camis", "group": "a", "url": "https://dh.example.com",
      "timeoutMs": 4000, "slowMs": 1500 },
    { "id": "home", "runtime": "strapi", "group": "a", "url": "https://home.example.com" },
    { "id": "vpc", "runtime": "strapi", "group": "b", "url": "https://vpc.example.com", "standby": true }
  ]
}
```

| Key | Meaning | Default |
| --- | --- | --- |
| `router.kind` | Where the router runs. Only `cloudflare-worker` so far. | `cloudflare-worker` |
| `router.host` | The project's public hostname, which the router answers at. | required |
| `health.path` | The health report's path on every instance. | `/api/_fleet/health` |
| `health.probeMinutes` | How often the router asks every instance for its report. | 1 |
| `health.failureThreshold` | Failures in a row that take an instance out. | 3 |
| `health.openSeconds` | How long an instance stays out before it is tried again. | 30 |
| `groups.<name>.database` | `sqlite`, `mysql` or `pgsql`. Instances of one group share one database. | required |
| `instances[].runtime` | `camis`, `strapi` or `strapi-php`. | required |
| `instances[].url` | The instance's own origin. https, or http on this machine. | required |
| `instances[].timeoutMs` | No response headers after this long is a failure. | 4000 |
| `instances[].slowMs` | Usual time to first byte above this puts the instance behind the others. | 1500 |
| `instances[].reads` | `false` for an instance that takes writes only. | `true` |
| `instances[].standby` | `true` for an instance that serves only when every other one is out. | `false` |

The **write group** is the first instance's group. A key the manifest does not know is refused,
so a misspelt option is never silently ignored.

## On each instance

Set three variables in the instance's environment:

```sh
FLEET_INSTANCE=dreamhost   # its id in fleet.json
FLEET_GROUP=a              # its group there
FLEET_TOKEN=...            # one long random value, the same on every instance
```

- **camis app:** nothing else; rebuild with this camis (`camis upgrade`) and run
  `php artisan config:cache` if the deployment caches its config.
- **Strapi:** install strapi-plugin-camis
  ([its README](../integrations/strapi-plugin-camis/README.md#in-a-fleet)).

Each instance should also treat the router's hostname as its public URL (`APP_URL` on a camis app,
`url` in Strapi's `config/server`), so the links it writes point at the fleet and not at itself.

The instance then answers `GET /api/_fleet/health`:

```json
{ "fleet": 1, "instance": "dreamhost", "group": "a", "runtime": "camis", "status": "ok",
  "time": "2027-01-01T10:00:00.000Z" }
```

`status` is `degraded`, with HTTP 503, when the instance cannot reach its database. With
`Authorization: Bearer <FLEET_TOKEN>` the report adds `version`, `database`, `readOnly`,
`schemaHash` and `secrets`: a fingerprint of each secret, keyed by the token, never a value
(`packages/fleet/fixtures/health/detailed.json`). An instance with none of the variables set
answers 404.

## Commands

```sh
camis fleet status  [--fleet fleet.json]      # who is up, who serves, whether writes are possible
camis fleet doctor  [--fleet fleet.json]      # what must match across the fleet, and does not
camis fleet router  [--fleet fleet.json] [--out fleet-router]
```

`status` exits 1 when nothing can serve or the write group is out. `doctor` needs `FLEET_TOKEN` in
the shell's environment to compare anything; it exits 1 on an error:

| Finding | Severity |
| --- | --- |
| An instance is down, degraded, or answers as another instance | error |
| A secret differs between instances, or is set on some and not others | error |
| Instances of one runtime serve different content models | error |
| An instance runs on another database than its group declares | error |
| Versions differ within a runtime; a clock is more than 2 s off; a writer is read-only | warning |

camis reports `appKey`, `jwtSecret`, `adminJwtSecret`, `apiTokenSalt` and `transferTokenSalt`;
Strapi reports `appKeys`, `jwtSecret`, `adminJwtSecret`, `apiTokenSalt`, `transferTokenSalt` and
`encryptionKey`. Secrets are compared by name, so the names both runtimes share must hold the same
values for a token issued by one instance to be accepted by another.

## The router

`camis fleet router` writes three files: `worker.js` (the routing rule bundled with the manifest),
`wrangler.jsonc` and a copy of the manifest with its defaults filled in. Deploy them with
Cloudflare's CLI, from an account whose DNS holds `router.host`:

```sh
camis fleet router --out fleet-router
cd fleet-router
npx wrangler deploy
npx wrangler secret put FLEET_TOKEN     # optional: unlocks /_fleet/router
```

Changing the priority order, a timeout or the instance list is an edit to `fleet.json`, then the
same two commands. A home server with no fixed address joins through a Cloudflare Tunnel, whose
hostname is its `url`.

How a request is routed:

1. **Reads** (`GET`, `HEAD`, `OPTIONS`) try the instances in priority order: the fast ones first,
   then the slow ones, a standby last. A timeout, a refused connection or a 502, 503 or 504 moves
   the request to the next instance. Any other answer, a 404 or a 500 included, is the instance's
   own and goes back as it is.
2. **Writes** go to the write group only, to its first instance that is not out, and are sent
   once: a write that failed on the way may have been applied, so the caller gets a 502 and
   decides. While the whole write group is out, writes fail; they do not move to another group
   until the write lease exists.
3. **Out:** `failureThreshold` failures in a row take an instance out for `openSeconds`. Then it
   is tried again, and one answer brings it back.
4. **Slow:** the router keeps a moving average of each instance's time to first byte. Above
   `slowMs` (after at least three answers) the instance goes behind the faster ones; it returns
   when the average falls under 70% of `slowMs`, so it does not flap.
5. **Probes:** every `probeMinutes` the router asks each instance for its health report, so an
   instance that is out is found without a visitor waiting for a timeout, and a slow one that
   gets no traffic can recover.
6. When every instance is out, the request is tried anyway, in priority order. If none answers,
   the router answers 503 in Strapi's error shape with `Retry-After`.

Every response carries `X-Camis-Served-By: <instance id>`. Instances receive `X-Forwarded-Host`
and `X-Forwarded-Proto` with the public hostname.

`GET /_fleet/router` with the fleet token shows what the router knows: per instance, whether it is
in or out, slow, its failures in a row and its usual latency.

The router's state lives in one Durable Object (SQLite-backed, which Cloudflare's free plan
includes), shared by every copy of the Worker. A copy reads it at most every five seconds and
writes to it only when an instance fails or changes state, so a request in the common case makes
no extra round trip.

## For contributors

- `packages/fleet/src/fleet-manifest.ts`: the manifest and its problems.
- `health-report.ts`, `fixtures/health/`: the wire format. A runtime's test reads the fixtures.
- `fleet-status.ts`, `fleet-doctor.ts`, `http-probe.ts`: what the CLI commands do.
- `route-plan.ts`, `route-request.ts`: the routing rule, pure, shared by every router.
- `router-worker.ts`, `emit-router.ts`: the Worker and its bundling (esbuild); tested in Miniflare.
- camis's report: `adapter-filament/src/strapi-api/core/php/app/Http/Controllers/FleetHealth.php`
  and `config/camis-fleet.php`; `scripts/php/FleetHealthTest.php` runs in the boot job.
- Strapi's report: `integrations/strapi-plugin-camis/server/src/services/fleet-health.ts`.
