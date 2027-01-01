<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * The fleet's health report at /api/_fleet/health (camis fleet status, camis fleet doctor and the
 * fleet's router), in the shape of packages/fleet/fixtures/health: not found on an app that is in no
 * fleet; the short report for anyone; the detailed one for the fleet token alone, with a keyed
 * fingerprint of each secret and never a value; 503 and degraded when the database is out of reach.
 * CI copies this into the scaffolded app's tests/Feature (the strapi-api fixture).
 */
class FleetHealthTest extends TestCase
{
    private const SHORT = ['fleet', 'instance', 'group', 'runtime', 'status', 'time'];

    private const DETAIL = ['version', 'database', 'readOnly', 'schemaHash', 'secrets'];

    private const TOKEN = 'fleet-token-for-tests';

    private function joinFleet(): void
    {
        config([
            'camis-fleet.instance' => 'dreamhost',
            'camis-fleet.group' => 'a',
            'camis-fleet.token' => self::TOKEN,
            'camis-fleet.secrets' => ['appKey' => 'app-key', 'jwtSecret' => 'jwt-secret', 'adminJwtSecret' => ''],
        ]);
    }

    public function test_an_app_in_no_fleet_has_no_health_report(): void
    {
        config(['camis-fleet.instance' => '', 'camis-fleet.group' => '']);

        $this->getJson('/api/_fleet/health')->assertStatus(404)->assertExactJson(['data' => null, 'error' => [
            'status' => 404, 'name' => 'NotFoundError', 'message' => 'Not Found', 'details' => [],
        ]]);
    }

    public function test_anyone_gets_the_short_report(): void
    {
        $this->joinFleet();

        $response = $this->getJson('/api/_fleet/health')->assertOk();

        self::assertSame(self::SHORT, array_keys($response->json()));
        $response->assertJson(['fleet' => 1, 'instance' => 'dreamhost', 'group' => 'a', 'runtime' => 'camis', 'status' => 'ok']);
        self::assertMatchesRegularExpression('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/', $response->json('time'));
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
    }

    public function test_the_fleet_token_adds_what_doctor_compares(): void
    {
        $this->joinFleet();

        $response = $this->getJson('/api/_fleet/health', ['Authorization' => 'Bearer '.self::TOKEN])->assertOk();

        self::assertSame([...self::SHORT, ...self::DETAIL], array_keys($response->json()));
        $driver = DB::connection()->getDriverName();
        self::assertSame($driver === 'mariadb' ? 'mysql' : $driver, $response->json('database.client'));
        self::assertTrue($response->json('database.reachable'));
        self::assertIsInt($response->json('database.latencyMs'));
        self::assertFalse($response->json('readOnly'));
        self::assertMatchesRegularExpression('/^([0-9a-f]{64}|unknown)$/', $response->json('schemaHash'));
        self::assertIsString($response->json('version'));
        self::assertSame([
            'appKey' => substr(hash_hmac('sha256', 'app-key', self::TOKEN), 0, 16),
            'jwtSecret' => substr(hash_hmac('sha256', 'jwt-secret', self::TOKEN), 0, 16),
            'adminJwtSecret' => null,
        ], $response->json('secrets'));
        self::assertStringNotContainsString('jwt-secret', (string) $response->getContent());
    }

    public function test_any_other_bearer_gets_the_short_report_and_no_refusal(): void
    {
        $this->joinFleet();

        foreach (['wrong', str_repeat('a', 256)] as $bearer) {
            $response = $this->getJson('/api/_fleet/health', ['Authorization' => 'Bearer '.$bearer])->assertOk();
            self::assertSame(self::SHORT, array_keys($response->json()));
        }
    }

    public function test_no_token_set_means_no_detailed_report_for_an_empty_bearer(): void
    {
        $this->joinFleet();
        config(['camis-fleet.token' => '']);

        $response = $this->getJson('/api/_fleet/health', ['Authorization' => 'Bearer '])->assertOk();

        self::assertSame(self::SHORT, array_keys($response->json()));
    }

    public function test_a_database_out_of_reach_is_degraded_and_503(): void
    {
        $this->joinFleet();
        // A connection no server answers: port 7499 on the loopback is never listened on by the tests.
        config([
            'database.connections.unreachable' => [
                'driver' => 'mysql', 'host' => '127.0.0.1', 'port' => 7499, 'database' => 'camis',
                'username' => 'camis', 'password' => 'camis', 'options' => [\PDO::ATTR_TIMEOUT => 1],
            ],
            'database.default' => 'unreachable',
        ]);

        $short = $this->getJson('/api/_fleet/health')->assertStatus(503);
        self::assertSame('degraded', $short->json('status'));
        self::assertSame(self::SHORT, array_keys($short->json()));

        $detailed = $this->getJson('/api/_fleet/health', ['Authorization' => 'Bearer '.self::TOKEN])->assertStatus(503);
        self::assertSame(['client' => 'mysql', 'reachable' => false, 'latencyMs' => null], $detailed->json('database'));
        self::assertStringNotContainsString('7499', (string) $detailed->getContent());
    }
}
