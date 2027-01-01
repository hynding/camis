<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Support\StrapiError;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * The fleet's health report (camis fleet status, camis fleet doctor and the fleet's router), version
 * 1, at /api/_fleet/health once FLEET_INSTANCE and FLEET_GROUP name this deployment; until then the
 * path is not found, as on an app that is in no fleet.
 *
 * Anyone may ask whether the instance serves: 200 with status ok, or 503 with status degraded when
 * the database is out of reach, which is what takes the instance out of the router's order. The
 * fleet token (FLEET_TOKEN, as a bearer) adds what doctor compares across instances: the version,
 * the database, a hash of the content model and a fingerprint of each secret that must match, keyed
 * by the token so that it says nothing to anyone without it.
 */
final class FleetHealth
{
    private const REPORT_VERSION = 1;

    /** Laravel's driver names as the report names a database. */
    private const CLIENTS = ['sqlite' => 'sqlite', 'mysql' => 'mysql', 'mariadb' => 'mysql', 'pgsql' => 'pgsql'];

    public function __invoke(Request $request): JsonResponse
    {
        $instance = (string) config('camis-fleet.instance');
        $group = (string) config('camis-fleet.group');
        if ($instance === '' || $group === '') {
            throw new StrapiError(404, 'NotFoundError', 'Not Found');
        }
        $latency = $this->databaseLatency();
        $report = [
            'fleet' => self::REPORT_VERSION,
            'instance' => $instance,
            'group' => $group,
            'runtime' => 'camis',
            'status' => $latency === null ? 'degraded' : 'ok',
            'time' => now()->utc()->format('Y-m-d\TH:i:s.v\Z'),
        ];
        $token = (string) config('camis-fleet.token');
        if ($token !== '' && hash_equals($token, (string) $request->bearerToken())) {
            $report += [
                'version' => $this->version(),
                'database' => [
                    'client' => self::CLIENTS[DB::connection()->getDriverName()] ?? DB::connection()->getDriverName(),
                    'reachable' => $latency !== null,
                    'latencyMs' => $latency,
                ],
                'readOnly' => false,
                'schemaHash' => $this->schemaHash(),
                'secrets' => $this->fingerprints($token),
            ];
        }

        return response()->json($report, $latency === null ? 503 : 200, ['Cache-Control' => 'no-store']);
    }

    /** How long the database took to answer, in whole milliseconds; null when it did not. */
    private function databaseLatency(): ?int
    {
        $started = hrtime(true);
        try {
            DB::connection()->select('select 1');
        } catch (Throwable) {
            return null;
        }

        return (int) round((hrtime(true) - $started) / 1_000_000);
    }

    /** The camis that built this app, as camis upgrade records it. */
    private function version(): string
    {
        $record = @file_get_contents(base_path('.camis/version.json'));
        $decoded = $record === false ? null : json_decode($record, true);
        $version = is_array($decoded) ? ($decoded['camis'] ?? null) : null;

        return is_string($version) && $version !== '' ? $version : 'unknown';
    }

    /**
     * A hash of the content model this build serves: its Strapi schemas where the build has them,
     * otherwise the record of every file the generator wrote. Two deployments of one build agree.
     */
    private function schemaHash(): string
    {
        foreach ([resource_path('strapi/schemas.jsonl'), base_path('.camis/manifest.json')] as $file) {
            $hash = is_file($file) ? hash_file('sha256', $file) : false;
            if ($hash !== false) {
                return $hash;
            }
        }

        return 'unknown';
    }

    /**
     * @return array<string, string|null> each secret's fingerprint, null for one that is not set
     */
    private function fingerprints(string $token): array
    {
        $fingerprints = [];
        foreach ((array) config('camis-fleet.secrets') as $name => $secret) {
            $fingerprints[(string) $name] = is_string($secret) && $secret !== ''
                ? substr(hash_hmac('sha256', $secret, $token), 0, 16)
                : null;
        }

        return $fingerprints;
    }
}
