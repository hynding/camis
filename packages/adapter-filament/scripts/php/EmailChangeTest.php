<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\EmailChanges\Pages\ListEmailChanges;
use App\Models\AdminUser;
use App\Models\EmailChange;
use App\Models\StrapiWebhook;
use App\Models\User;
use App\Support\ContentTypeBuilderSchema;
use App\Support\StrapiAccounts;
use App\Support\StrapiApiTokens;
use App\Support\StrapiUsers;
use App\Support\StrapiWebhooks;
use Filament\Facades\Filament;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Hashing\BcryptHasher;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use PHPUnit\Framework\Attributes\DataProvider;
use Spatie\Permission\PermissionRegistrar;
use Symfony\Component\Mailer\Envelope;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\TransportInterface;
use Symfony\Component\Mime\Email;
use Symfony\Component\Mime\RawMessage;
use Tests\TestCase;

/**
 * An account changes its address by a mailed link (the email-change fixture, issue #162). First the
 * scenarios both targets answer alike (EMAIL_CHANGE_VECTORS, which the overlay writes to
 * tests/Fixtures; the Strapi target's smoke sends the same over HTTP), then what they cannot reach:
 * failures, writes at the same moment, GraphQL and the admin. CI's email-change job copies this
 * into the scaffolded app's tests/Feature, once per database.
 */
class EmailChangeTest extends TestCase
{
    use RefreshDatabase;

    private const ASK = '/api/account/email-change';

    private const RESEND = self::ASK.'/resend';

    private const CONFIRM = self::ASK.'/confirm';

    private const REFUSED = 'This link is not valid, or has expired';

    private string $log;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $vectors = self::vectors();
        config([
            'camis.auth_throttle_per_minute' => 600,
            'camis-email-change.url' => $vectors['url'],
        ]);
        foreach (['RequestEmailChange', 'ResendEmailChange', 'ConfirmEmailChange'] as $endpoint) {
            config(["camis-endpoints.{$endpoint}.throttle_per_minute" => 1000]);
        }
        $this->log = sys_get_temp_dir().'/camis-email-change-'.bin2hex(random_bytes(4)).'.log';
        config(['logging.channels.probe' => ['driver' => 'single', 'path' => $this->log], 'logging.default' => 'probe']);
        Log::setDefaultDriver('probe');
        Mail::getSymfonyTransport()->flush();
    }

    protected function tearDown(): void
    {
        $log = is_file($this->log) ? (string) file_get_contents($this->log) : '';
        @unlink($this->log);
        parent::tearDown();
        // Whatever a test did, no address and no code of it is in the log.
        self::assertStringNotContainsString('@camis.test', $log);
        self::assertDoesNotMatchRegularExpression('/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/', $log);
    }

    /** @return array{url: string, password: string, subjects: array<string, string>, scenarios: list<array<string, mixed>>} */
    private static function vectors(): array
    {
        return json_decode((string) file_get_contents(__DIR__.'/../Fixtures/email-change-vectors.json'), true, flags: JSON_THROW_ON_ERROR);
    }

    // --------------------------------------------------------------------------- the scenarios

    /** @return iterable<string, array{array<string, mixed>, string}> */
    public static function scenarios(): iterable
    {
        foreach (['legacy-support', 'refresh'] as $mode) {
            foreach (self::vectors()['scenarios'] as $scenario) {
                yield "{$scenario['name']} ({$mode})" => [$scenario, $mode];
            }
        }
    }

    /** @param array<string, mixed> $scenario */
    #[DataProvider('scenarios')]
    public function test_the_answers_and_mails_are_those_of_every_target(array $scenario, string $mode): void
    {
        config(['camis.users_permissions.jwt_management' => $mode]);
        $sessions = [];
        foreach ($scenario['accounts'] as $account) {
            $sessions[$account] = $this->register($account);
        }
        $kept = [];
        $filled = function (mixed $value) use (&$kept, &$filled): mixed {
            return match (true) {
                is_string($value) => (string) preg_replace_callback('/\{\{(\w+)\}\}/', fn (array $m): string => $kept[$m[1]], $value),
                is_array($value) => array_map($filled, $value),
                default => $value,
            };
        };
        foreach ($scenario['steps'] as $i => $step) {
            $at = "step {$i} ({$step['method']} {$step['path']})";
            if (isset($step['expiresFirst'])) {
                DB::table('email_changes')->update(['expires_at' => now()->subSecond()]);
            }
            $before = count(self::mails());
            $response = $this->send($step['method'], '/api'.$filled($step['path']), $filled($step['body'] ?? null), isset($step['as']) ? $sessions[$step['as']] : null);
            self::assertContains($response->getStatusCode(), (array) $step['status'], "{$at}: {$response->getContent()}");
            $body = $response->getStatusCode() === 204 ? null : $response->json();
            foreach ($step['answer'] ?? [] as $path => $value) {
                $value = $filled($value);
                $actual = str_ends_with($path, '.length') ? count(data_get($body, substr($path, 0, -7))) : data_get($body, $path);
                $value === '*' ? self::assertIsString($actual, "{$at}: {$path}") : self::assertEquals($value, $actual, "{$at}: {$path}");
            }
            foreach ($step['absent'] ?? [] as $path) {
                self::assertSame('none', data_get($body, $path, 'none'), "{$at}: {$path}");
            }
            if (str_starts_with($step['path'], '/account/') && $step['status'] !== 403) {
                self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'), $at);
            }
            if ($step['status'] === 429) {
                self::assertGreaterThan(0, (int) $response->headers->get('Retry-After'), $at);
            }
            $this->assertMailed($step['mails'] ?? [], array_slice(self::mails(), $before), $at);
            if (isset($step['keepCode'])) {
                $kept[$step['keepCode']] = $this->lastCode();
            }
            if (isset($step['keepId'])) {
                $kept[$step['keepId']] = data_get($body, 'data.0.documentId');
            }
            if (isset($step['signsIn'])) {
                $sessions[$step['signsIn']] = (string) data_get($body, 'jwt');
            }
        }
    }

    /**
     * @param list<array{to: string, kind: string, about?: string}> $wanted
     * @param list<Email> $sent
     */
    private function assertMailed(array $wanted, array $sent, string $at): void
    {
        $subjects = array_flip(self::vectors()['subjects']);
        $got = array_map(fn (Email $mail): string => $subjects[$mail->getSubject()].' to '.$mail->getTo()[0]->getAddress(), $sent);
        self::assertEqualsCanonicalizing(array_map(fn (array $mail): string => "{$mail['kind']} to {$mail['to']}", $wanted), $got, $at);
        foreach ($sent as $i => $mail) {
            $text = (string) $mail->getTextBody();
            self::assertNull($mail->getHtmlBody(), $at);
            self::assertStringNotContainsString('{{', $text, $at);
            self::assertSame(str_starts_with($got[$i], 'link '), str_contains($text, self::vectors()['url'].'?code='), $at);
            foreach ($wanted as $one) {
                if ("{$one['kind']} to {$one['to']}" === $got[$i] && isset($one['about'])) {
                    self::assertStringContainsString($one['about'], $text, $at);
                }
            }
        }
    }

    // --------------------------------------------------------------------------------- helpers

    /** As a fresh request finds the app: StrapiCredentials switches the default guard. */
    private function send(string $method, string $path, mixed $body = null, ?string $jwt = null): TestResponse
    {
        $this->app['auth']->shouldUse('web');
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();
        if ($jwt !== null) {
            $this->withToken($jwt);
        }
        if ($body !== null) {
            return $this->json($method, $path, $body);
        }

        return $this->call($method, $path, [], [], [], $this->transformHeadersToServerVars(['Accept' => 'application/json'] + $this->defaultHeaders));
    }

    private function register(string $name): string
    {
        $email = str_contains($name, '@') ? $name : "{$name}@camis.test";

        return (string) $this->send('POST', '/api/auth/local/register', ['username' => $name, 'email' => $email, 'password' => self::password()])->assertOk()->json('jwt');
    }

    private static function password(): string
    {
        return self::vectors()['password'];
    }

    private static function account(string $name): User
    {
        return User::query()->where('username', $name)->sole();
    }

    private function ask(string $jwt, string $email): TestResponse
    {
        return $this->send('POST', self::ASK, ['email' => $email, 'password' => self::password()], $jwt);
    }

    private function confirm(string $code): TestResponse
    {
        return $this->send('POST', self::CONFIRM, ['token' => $code]);
    }

    /** An account that has asked for $email: its session and the link's code. */
    private function asked(string $name, string $email): array
    {
        $jwt = $this->register($name);
        $this->ask($jwt, $email)->assertOk();

        return [$jwt, $this->lastCode()];
    }

    /** @return list<Email> */
    private static function mails(): array
    {
        return Mail::getSymfonyTransport()->messages()->map(fn (SentMessage $sent): Email => $sent->getOriginalMessage())->values()->all();
    }

    /** Mails go where they went, but for those to $address. */
    private static function refuseMailTo(string $address): void
    {
        app('mailer')->setSymfonyTransport(new class (Mail::getSymfonyTransport(), $address) implements TransportInterface {
            public function __construct(private TransportInterface $mailer, private string $refused)
            {
            }

            public function send(RawMessage $message, ?Envelope $envelope = null): ?SentMessage
            {
                if ($message instanceof Email && $message->getTo()[0]->getAddress() === $this->refused) {
                    throw new TransportException("550 <{$this->refused}> unknown");
                }

                return $this->mailer->send($message, $envelope);
            }

            /** @return \Illuminate\Support\Collection<int, SentMessage> */
            public function messages(): \Illuminate\Support\Collection
            {
                return $this->mailer->messages();
            }

            public function __toString(): string
            {
                return 'refusing://';
            }
        });
    }

    private function lastCode(): string
    {
        foreach (array_reverse(self::mails()) as $mail) {
            if (preg_match('/\?code=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/', (string) $mail->getTextBody(), $match) === 1) {
                return $match[1];
            }
        }
        self::fail('no link was mailed');
    }

    private function assertRefused(TestResponse $response): void
    {
        $response->assertStatus(400)->assertJsonPath('error.message', self::REFUSED);
    }

    private function assertUnavailable(TestResponse $response, string $why): void
    {
        $response->assertStatus(503)->assertExactJson(['data' => null, 'error' => ['status' => 503, 'name' => 'ServiceUnavailableError', 'message' => 'Service Unavailable', 'details' => []]]);
        self::assertStringContainsString("camis: a change of address was answered 503: {$why}", (string) file_get_contents($this->log));
    }

    /** Runs $work once, right after the next password found to match. */
    private function onceAPasswordMatched(\Closure $work): void
    {
        app('hash')->extend('camis-hook', fn () => new class ($work) extends BcryptHasher {
            public function __construct(private ?\Closure $work)
            {
                parent::__construct(['rounds' => 4]);
            }

            public function check(#[\SensitiveParameter] $value, $hashedValue, array $options = []): bool
            {
                $matches = parent::check($value, $hashedValue, $options);
                if ($matches && $this->work !== null) {
                    [$work, $this->work] = [$this->work, null];
                    $work();
                }

                return $matches;
            }
        });
        config(['hashing.driver' => 'camis-hook']);
        app('hash')->forgetDrivers();
    }

    // ----------------------------------------------------------------------- what is kept, sent

    public function test_only_the_hash_of_the_code_is_kept(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');

        $row = (array) DB::table('email_changes')->sole();
        self::assertSame(hash('sha256', $code), $row['token_hash']);
        self::assertStringNotContainsString($code, (string) json_encode($row));
        self::assertEqualsWithDelta(now()->addMinutes(30)->getTimestamp(), EmailChange::query()->sole()->expires_at->getTimestamp(), 5);
    }

    public function test_the_answer_tells_the_expiry_the_type_answers(): void
    {
        $jwt = $this->register('ada');
        $expiry = $this->ask($jwt, 'ada.new@camis.test')->json('data.expiresAt');

        self::assertMatchesRegularExpression('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/', $expiry);
        self::assertSame($expiry, $this->send('GET', '/api/email-changes', null, $jwt)->json('data.0.expiresAt'));
    }

    public function test_an_address_that_reads_as_a_placeholder_is_left_as_it_is(): void
    {
        $jwt = $this->register('ada');
        $this->ask($jwt, '{{minutes}}@camis.test')->assertOk();

        $asked = collect(self::mails())->last(fn (Email $mail): bool => $mail->getTo()[0]->getAddress() === 'ada@camis.test');
        self::assertStringContainsString('{{minutes}}@camis.test', (string) $asked->getTextBody());
    }

    public function test_its_writes_send_no_webhook(): void
    {
        Http::fake();
        StrapiWebhook::create(['name' => 'site', 'url' => 'https://example.test/hook', 'headers' => [], 'events' => ['entry.create', 'entry.update', 'entry.delete']]);
        [$jwt] = $this->asked('ada', 'ada.new@camis.test');
        $this->send('POST', self::RESEND, null, $jwt)->assertOk();
        $this->confirm($this->lastCode())->assertOk();
        StrapiWebhooks::flush();

        Http::assertNotSent(fn ($request): bool => ($request['model'] ?? null) === 'email-change');
    }

    /** @return array<string, array{string, string, array<string, string>}> */
    public static function heardDeletions(): array
    {
        return [
            'its owner cancels it' => ['DELETE', '/api/email-changes/%s'],
            'the account goes' => ['DELETE', '/api/users/me'],
        ];
    }

    #[DataProvider('heardDeletions')]
    public function test_a_webhook_is_not_sent_the_address_nobody_proved(string $method, string $path): void
    {
        [$jwt] = $this->asked('ada', 'ada.new@camis.test');
        $id = EmailChange::query()->sole()->document_id;
        Http::fake();
        StrapiWebhook::create(['name' => 'site', 'url' => 'https://example.test/hook', 'headers' => [], 'events' => ['entry.delete']]);

        $this->send($method, sprintf($path, $id), ['password' => self::password()], $jwt)->assertSuccessful();
        StrapiWebhooks::flush();

        Http::assertSent(fn ($request): bool => $request['model'] === 'email-change' && $request['entry']['documentId'] === $id);
        Http::assertNotSent(fn ($request): bool => str_contains((string) $request->body(), 'ada.new'));
    }

    /** A bound of the mails to one address, whoever asks: the mail is skipped, and answered as sent. */
    public function test_an_address_over_its_mails_keeps_the_link_it_has(): void
    {
        config(['camis.users_permissions.account_mail_per_hour' => 1]);
        [$jwt, $code] = $this->asked('ada', 'ada.new@camis.test');
        $before = count(self::mails());

        $this->send('POST', self::RESEND, null, $jwt)->assertOk()->assertJsonPath('data.email', 'ada.new@camis.test');

        self::assertCount($before, self::mails());
        $this->confirm($code)->assertOk();
    }

    // -------------------------------------------------------------------------------- failures

    /** @return iterable<string, array{?string}> */
    public static function urls(): iterable
    {
        yield 'none' => [null];
        yield 'empty' => [''];
        yield 'no address' => ['site.camis.test/confirm'];
        yield 'plain http' => ['http://site.camis.test/confirm'];
        yield 'a query' => ['https://site.camis.test/confirm?a=b'];
        yield 'a fragment' => ['https://site.camis.test/confirm#a'];
        yield 'credentials' => ['https://user:secret@site.camis.test/confirm'];
        yield 'another scheme' => ['javascript://site.camis.test/%0aalert(1)'];
        yield 'a host that only begins as this machine' => ['http://localhost.camis.test/confirm'];
        yield 'a line break' => ["https://site.camis.test/confirm\n"];
        yield 'a backslash' => ['http://site.camis.test\\@localhost/confirm'];
    }

    #[DataProvider('urls')]
    public function test_a_link_that_could_be_read_on_its_way_is_never_mailed(?string $url): void
    {
        $jwt = $this->register('ada');
        config(['camis-email-change.url' => $url]);

        $this->assertUnavailable($this->ask($jwt, 'ada.new@camis.test'), 'CAMIS_EMAIL_CHANGE_URL');

        self::assertSame(0, EmailChange::query()->count());
        self::assertSame([], self::mails());
    }

    public function test_a_page_on_this_machine_may_be_plain_http(): void
    {
        $jwt = $this->register('ada');
        foreach (['http://localhost:3000/confirm', 'http://127.0.0.1/confirm', 'http://[::1]:8080/confirm'] as $url) {
            config(['camis-email-change.url' => $url]);
            $this->ask($jwt, 'ada.new@camis.test')->assertOk();
        }
    }

    public function test_a_mail_that_fails_keeps_nothing(): void
    {
        $jwt = $this->register('ada');
        self::refuseMailTo('ada.new@camis.test');

        $this->assertUnavailable($this->ask($jwt, 'ada.new@camis.test'), 'the mail could not be sent (TransportException)');

        self::assertSame(0, EmailChange::query()->count());
        $this->send('POST', self::RESEND, null, $jwt)->assertStatus(404);
    }

    public function test_a_mailbox_that_refuses_the_notice_keeps_no_account(): void
    {
        $jwt = $this->register('ada');
        self::refuseMailTo('ada@camis.test');

        $this->ask($jwt, 'ada.new@camis.test')->assertOk();

        self::assertStringContainsString('could not be sent (TransportException)', (string) file_get_contents($this->log));
        $this->confirm($this->lastCode())->assertOk();
        self::assertSame('ada.new@camis.test', self::account('ada')->email);
    }

    public function test_a_confirmation_whose_notice_fails_is_a_confirmation(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        self::refuseMailTo('ada@camis.test');

        $this->confirm($code)->assertOk()->assertExactJson(['data' => ['email' => 'ada.new@camis.test']]);

        self::assertStringContainsString('TransportException', (string) file_get_contents($this->log));
    }

    public function test_a_hook_that_throws_keeps_the_old_address_and_the_link(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        $throws = true;
        User::updating(function () use (&$throws): void {
            if ($throws) {
                throw new \RuntimeException('not ada.new@camis.test');
            }
        });

        $this->assertUnavailable($this->confirm($code), 'it failed (RuntimeException)');

        self::assertSame('ada@camis.test', self::account('ada')->email);
        $throws = false;
        $this->confirm($code)->assertOk();
    }

    // ------------------------------------------------------------------- when a change dies

    /** @return array<string, array{\Closure(self, User): mixed}> */
    public static function credentialChanges(): array
    {
        return [
            'an administrator sets the password' => [fn (self $test, User $user) => $user->forceFill(['password' => bcrypt('another one')])->save()],
            'an administrator changes the address' => [fn (self $test, User $user) => $user->forceFill(['email' => 'moved@camis.test'])->save()],
            'a code resets the password' => [function (self $test, User $user): void {
                $user->forceFill(['reset_password_token' => 'a-code'])->save();
                $test->send('POST', '/api/auth/reset-password', ['code' => 'a-code', 'password' => 'another one', 'passwordConfirmation' => 'another one'])->assertOk();
            }],
        ];
    }

    #[DataProvider('credentialChanges')]
    public function test_it_ends_with_the_credentials_it_was_asked_with(\Closure $change): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        [, $other] = $this->asked('grace', 'grace.new@camis.test');

        $change($this, self::account('ada'));

        self::assertSame(['grace.new@camis.test'], EmailChange::query()->pluck('new_email')->all());
        $this->assertRefused($this->confirm($code));
        $this->confirm($other)->assertOk();
    }

    public function test_it_outlives_a_write_that_changes_no_credential(): void
    {
        [$jwt, $code] = $this->asked('ada', 'ada.new@camis.test');
        self::account('ada')->forceFill(['username' => 'countess'])->save();
        $this->send('POST', '/api/auth/logout', null, $jwt);

        $this->confirm($code)->assertOk();
    }

    public function test_it_goes_with_the_accounts_row_whatever_deletes_that(): void
    {
        // As an app from which the option was taken: the table is left, and no code of the flow.
        $this->asked('ada', 'ada.new@camis.test');

        DB::table('users')->where('username', 'ada')->delete();

        self::assertSame(0, DB::table('email_changes')->count());
    }

    public function test_the_next_ask_deletes_those_that_expired(): void
    {
        $this->asked('ada', 'ada.new@camis.test');
        $this->travel(31)->minutes();
        $this->asked('grace', 'grace.new@camis.test');

        self::assertSame(['grace.new@camis.test'], EmailChange::query()->pluck('new_email')->all());
    }

    /** The scheduler as cron calls it, at the minute of the sweep, beside a task of the project's own. */
    private function atTheSweep(): int
    {
        $ran = 0;
        app(Schedule::class)->call(function () use (&$ran): void {
            $ran++;
        })->everyMinute()->name('own');
        $this->travelTo(now()->addDay()->setTime(3, 41));
        $this->artisan('schedule:run')->assertExitCode(0);

        return $ran;
    }

    /** @return int the id of a change that waits, or that is over */
    private static function kept(string $name, \DateTimeInterface $expires): int
    {
        $user = StrapiUsers::add(['username' => $name, 'email' => "{$name}@camis.test", 'password' => 'x', 'confirmed' => true]);

        return DB::table('email_changes')->insertGetId(['document_id' => $name, 'owner_id' => $user->id, 'new_email' => "{$name}.new@camis.test", 'token_hash' => hash('sha256', $name), 'expires_at' => $expires]);
    }

    public function test_each_day_those_that_expired_are_deleted_and_no_other(): void
    {
        $sweep = now()->addDay()->setTime(3, 41);
        for ($i = 0; $i < 230; $i++) {
            self::kept("over{$i}", $sweep->copy()->subSeconds($i + 1));
        }
        self::kept('ada', $sweep->copy()->addSecond());

        self::assertSame(1, $this->atTheSweep());

        self::assertSame(['ada.new@camis.test'], EmailChange::query()->pluck('new_email')->all());
    }

    public function test_one_that_cannot_be_deleted_keeps_no_other(): void
    {
        $stuck = [self::kept('ada', now()->subMinute()), self::kept('bob', now()->subMinute())];
        self::kept('grace', now()->subMinute());
        DB::beforeExecuting(function (string $sql, array $bindings) use ($stuck): void {
            if (str_starts_with($sql, 'delete') && str_contains($sql, 'email_changes') && array_intersect($stuck, $bindings) !== []) {
                throw new \RuntimeException('not ada.new@camis.test');
            }
        });

        $this->atTheSweep();

        self::assertSame($stuck, DB::table('email_changes')->orderBy('id')->pluck('id')->all());
        self::assertSame(1, substr_count((string) @file_get_contents($this->log), 'were not deleted (RuntimeException)'));
    }

    public function test_one_good_again_as_the_sweep_comes_to_it_stays(): void
    {
        $id = self::kept('ada', now()->subMinute());
        DB::listen(function (QueryExecuted $query) use ($id): void {
            if (str_starts_with($query->sql, 'select') && str_contains($query->sql, 'email_changes')) {
                DB::table('email_changes')->where('id', $id)->update(['expires_at' => now()->addYear()]);
            }
        });

        $this->atTheSweep();

        self::assertSame(1, DB::table('email_changes')->count());
    }

    public function test_a_sweep_that_fails_stops_no_other_task(): void
    {
        Schema::drop('email_changes');

        self::assertSame(1, $this->atTheSweep());

        self::assertStringContainsString('were not deleted (QueryException)', (string) @file_get_contents($this->log));
    }

    /** @return array<string, array{\Closure(self, User, string): mixed}> */
    public static function deletions(): array
    {
        return [
            'its owner' => [fn (self $test, User $user, string $jwt) => $test->send('DELETE', '/api/users/me', ['password' => self::password()], $jwt)->assertOk()],
            'an administrator' => [fn (self $test, User $user) => StrapiAccounts::delete($user)],
            'the model' => [fn (self $test, User $user) => $user->delete()],
        ];
    }

    #[DataProvider('deletions')]
    public function test_it_goes_with_the_account_deleted_by(\Closure $delete): void
    {
        [$jwt, $code] = $this->asked('ada', 'ada.new@camis.test');

        $delete($this, self::account('ada'), $jwt);

        self::assertSame(0, EmailChange::query()->count());
        self::assertSame(0, User::query()->where('username', 'ada')->count());
        $this->assertRefused($this->confirm($code));
    }

    public function test_an_address_that_is_another_accounts_username_is_in_use(): void
    {
        $this->register('grace');
        self::account('grace')->forceFill(['username' => 'Wanted@camis.test'])->save();
        $jwt = $this->register('ada');

        $this->ask($jwt, 'wanted@camis.test')->assertOk();

        $sent = array_map(fn (Email $mail): array => [$mail->getTo()[0]->getAddress(), str_contains((string) $mail->getTextBody(), 'code=')], self::mails());
        self::assertSame([['wanted@camis.test', false], ['ada@camis.test', false]], $sent);
    }

    public function test_an_address_that_became_another_accounts_username_is_refused(): void
    {
        [, $code] = $this->asked('ada', 'wanted@camis.test');
        $this->register('grace');
        self::account('grace')->forceFill(['username' => 'Wanted@camis.test'])->save();

        $this->assertRefused($this->confirm($code));

        self::assertSame('ada@camis.test', self::account('ada')->email);
    }

    public function test_the_database_is_asked_the_same_of_an_address_in_use_as_of_a_free_one(): void
    {
        $this->register('grace');
        $jwt = $this->register('ada');
        // The session's last use is written once a second.
        $this->freezeSecond();
        $this->ask($jwt, 'first@camis.test')->assertOk();
        $seen = [];
        DB::listen(function ($query) use (&$seen): void {
            $seen[] = $query->sql;
        });
        $asked = function (string $email) use (&$seen, $jwt): array {
            $seen = [];
            $this->ask($jwt, $email)->assertOk();

            return $seen;
        };

        $free = $asked('free@camis.test');
        self::assertSame($free, $asked('grace@camis.test'));
        $looked = array_keys(array_filter($free, fn (string $sql): bool => str_contains($sql, 'lower(')));
        self::assertCount(1, $looked);
        // Every account is read: a query for one that has it stops at the first.
        self::assertMatchesRegularExpression('/^select count\(\*\)/', $free[$looked[0]]);
        self::assertDoesNotMatchRegularExpression('/limit|exists/', $free[$looked[0]]);
        // It takes a while on a large table, which no other write of the account waits for.
        $held = array_keys(array_filter($free, fn (string $sql): bool => str_contains($sql, 'for update')));
        if (DB::getDriverName() !== 'sqlite') {
            self::assertGreaterThan($looked[0], $held[0]);
        }
    }

    public function test_a_confirmation_holds_the_account_before_the_change(): void
    {
        if (DB::getDriverName() === 'sqlite') {
            self::markTestSkipped('SQLite runs one write at a time, and has no such lock.');
        }
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        $seen = [];
        DB::listen(function ($query) use (&$seen): void {
            $seen[] = $query->sql;
        });

        $this->confirm($code)->assertOk();

        $first = fn (string $pattern): int => (int) array_key_first(preg_grep($pattern, $seen));
        self::assertLessThan($first('/^delete from .email_changes./'), $first('/from .users.*for update/'));
    }

    public function test_a_blocked_account_confirms_nothing(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        self::account('ada')->forceFill(['blocked' => true])->save();

        $this->assertRefused($this->confirm($code));

        self::assertSame('ada@camis.test', self::account('ada')->email);
    }

    public function test_confirming_clears_the_codes_mailed_before_it(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        self::account('ada')->forceFill(['confirmed' => false, 'reset_password_token' => 'to the old address', 'confirmation_token' => 'this too'])->save();

        $this->confirm($code)->assertOk();

        $ada = self::account('ada');
        self::assertSame([null, null, true], [$ada->reset_password_token, $ada->confirmation_token, (bool) $ada->confirmed]);
    }

    // ---------------------------------------------------------------- writes at the same moment

    public function test_a_password_changed_while_it_was_checked_keeps_nothing(): void
    {
        $jwt = $this->register('ada');
        $this->onceAPasswordMatched(fn () => self::account('ada')->forceFill(['password' => password_hash('another one', PASSWORD_BCRYPT, ['cost' => 4])])->save());

        $this->ask($jwt, 'ada.new@camis.test')->assertStatus(401);

        self::assertSame(0, EmailChange::query()->count());
        self::assertSame([], self::mails());
    }

    public function test_an_address_taken_as_it_is_confirmed_is_refused_as_any_code(): void
    {
        [$jwt, $code] = $this->asked('ada', 'wanted@camis.test');
        $pending = true;
        // Another account's write, after the check of an address in use and before this one's.
        User::updating(function (User $user) use (&$pending): void {
            if ($pending) {
                $pending = false;
                DB::table('users')->insert(['name' => 'grace', 'username' => 'grace', 'email' => 'wanted@camis.test', 'password' => 'x', 'document_id' => 'g', 'created_at' => now(), 'updated_at' => now()]);
            }
        });

        $this->assertRefused($this->confirm($code));

        self::assertFalse($pending);
        self::assertSame('ada@camis.test', self::account('ada')->email);
        self::assertSame(0, EmailChange::query()->count());
        $this->send('GET', '/api/users/me', null, $jwt)->assertOk();
    }

    /** Only the users' own index says the address is taken: any other is the project's to hear of. */
    public function test_another_tables_unique_index_is_no_address_in_use(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        $pending = true;
        User::updating(function () use (&$pending): void {
            if ($pending) {
                $pending = false;
                $role = (array) DB::table('roles')->first();
                DB::table('roles')->insert(['id' => $role['id'] + 1000, 'document_id' => 'another'] + $role);
            }
        });

        $this->assertUnavailable($this->confirm($code), 'it failed (UniqueConstraintViolationException)');

        self::assertFalse($pending);
        $this->confirm($code)->assertOk();
    }

    public function test_a_change_replaced_since_it_was_looked_up_is_not_sent_again(): void
    {
        [$jwt] = $this->asked('ada', 'ada.new@camis.test');
        $sent = count(self::mails());
        $pending = true;
        DB::listen(function ($query) use (&$pending): void {
            if ($pending && str_starts_with($query->sql, 'select') && str_contains($query->sql, 'new_email')) {
                $pending = false;
                DB::table('email_changes')->update(['new_email' => 'another@camis.test']);
            }
        });

        $this->send('POST', self::RESEND, null, $jwt)->assertStatus(404);

        self::assertFalse($pending);
        self::assertCount($sent, self::mails());
        self::assertSame(['another@camis.test'], EmailChange::query()->pluck('new_email')->all());
    }

    public function test_a_code_used_while_it_was_looked_up_is_refused(): void
    {
        [, $code] = $this->asked('ada', 'ada.new@camis.test');
        $pending = true;
        DB::listen(function ($query) use (&$pending, $code): void {
            if ($pending && str_starts_with($query->sql, 'select') && str_contains($query->sql, 'token_hash')) {
                $pending = false;
                $this->confirm($code)->assertOk();
            }
        });

        $this->assertRefused($this->confirm($code));

        self::assertFalse($pending);
        self::assertCount(1, array_filter(self::mails(), fn (Email $mail): bool => $mail->getSubject() === self::vectors()['subjects']['changed']));
    }

    // ------------------------------------------------------------------------ who may, how often

    public function test_an_api_token_is_no_account(): void
    {
        $key = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'];

        $this->ask($key, 'x@camis.test')->assertStatus(403);
        $this->send('POST', self::RESEND, null, $key)->assertStatus(403);
    }

    /** With an account of the token's own number, which it must not be taken for. */
    public function test_an_api_token_is_not_the_account_a_session_is(): void
    {
        $this->register('ada');
        $key = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'];
        $this->app['auth']->forgetGuards();
        $this->actingAs(self::account('ada'), 'web');

        $this->withToken($key)->json('POST', self::ASK, ['email' => 'x@camis.test', 'password' => self::password()])->assertStatus(403);

        self::assertSame(0, EmailChange::query()->count());
    }

    /** The takeover of #162's review: a change moved to another account by who may write any row. */
    public function test_no_token_makes_a_change_another_accounts(): void
    {
        $this->register('victim');
        [, $code] = $this->asked('mallory', 'mine@camis.test');
        $change = EmailChange::query()->sole();
        $victim = self::account('victim')->id;
        $key = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'];

        $this->graphql("mutation { updateEmailChange(documentId: \"{$change->document_id}\", data: { owner: {$victim} }) { newEmail } }", $key)->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');
        $this->graphql("mutation { createEmailChange(data: { owner: {$victim} }) { newEmail } }", $key)->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');

        self::assertSame(['mallory'], EmailChange::query()->get()->map(fn (EmailChange $row): string => $row->owner->username)->all());
        $this->confirm($code)->assertOk();
        self::assertSame('victim@camis.test', self::account('victim')->email);
    }

    public function test_no_password_over_4096_bytes_is_hashed(): void
    {
        $jwt = $this->register('ada');
        $long = str_repeat('x', 4096);
        // The hash of what bcrypt reads of either.
        self::account('ada')->forceFill(['password' => password_hash(substr($long, 0, 72), PASSWORD_BCRYPT, ['cost' => 4])])->saveQuietly();
        $ask = fn (string $password): TestResponse => $this->send('POST', self::ASK, ['email' => 'ada.new@camis.test', 'password' => $password], $jwt);

        $ask($long.'x')->assertStatus(400)->assertJsonPath('error.message', 'The provided current password is invalid');
        $ask($long)->assertOk();
    }

    public function test_each_route_has_a_limit_of_its_own_per_caller(): void
    {
        config(['camis-endpoints.ConfirmEmailChange.throttle_per_minute' => 2]);
        $this->assertRefused($this->confirm('x'));
        $this->assertRefused($this->confirm('x'));
        $this->confirm('x')->assertStatus(429);
    }

    public function test_an_accounts_turns_are_counted_under_a_key_of_its_own_setting(): void
    {
        config(['camis-email-change.per_hour' => 1]);
        [$jwt] = $this->asked('ada', 'ada.new@camis.test');
        $this->send('POST', self::RESEND, null, $jwt)->assertStatus(429)->assertHeader('Retry-After');
        $this->travel(61)->minutes();
        // The link has expired by now, and the turn is there again.
        $this->send('POST', self::RESEND, null, $jwt)->assertStatus(404);
    }

    // --------------------------------------------------------------------------------- GraphQL

    private function graphql(string $query, ?string $jwt = null): TestResponse
    {
        return $this->send('POST', '/graphql', ['query' => $query], $jwt)->assertOk();
    }

    public function test_graphql_asks_resends_looks_up_and_confirms(): void
    {
        $jwt = $this->register('ada');
        $ask = 'mutation { requestEmailChange(email: "Ada.New@camis.test", password: "'.self::password().'") { email expiresAt } }';
        self::assertIsString($this->graphql($ask, $jwt)->assertJsonPath('data.requestEmailChange.email', 'ada.new@camis.test')->json('data.requestEmailChange.expiresAt'));
        $first = $this->lastCode();
        $this->graphql('mutation { resendEmailChange { email } }', $jwt)->assertJsonPath('data.resendEmailChange.email', 'ada.new@camis.test');
        $this->graphql('{ emailChanges { newEmail } }', $jwt)->assertJsonPath('data.emailChanges', [['newEmail' => 'ada.new@camis.test']]);
        $this->graphql('mutation { confirmEmailChange(token: "'.$first.'") { email } }')->assertJsonPath('errors.0.message', self::REFUSED);
        $this->graphql('mutation { confirmEmailChange(token: "'.$this->lastCode().'") { email } }')->assertJsonPath('data.confirmEmailChange', ['email' => 'ada.new@camis.test']);

        self::assertSame('ada.new@camis.test', self::account('ada')->email);
    }

    /** Strapi's GraphQL has a create and an update for every type: no role is granted either here. */
    public function test_graphql_writes_no_change_past_the_flow(): void
    {
        [$jwt] = $this->asked('ada', 'ada.new@camis.test');
        $id = $this->graphql('{ emailChanges { documentId } }', $jwt)->json('data.emailChanges.0.documentId');
        $data = 'data: { newEmail: "x@camis.test", tokenHash: "'.hash('sha256', 'x').'" }';

        $this->graphql("mutation { createEmailChange({$data}) { newEmail } }", $jwt)->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');
        $this->graphql("mutation { updateEmailChange(documentId: \"{$id}\", {$data}) { newEmail } }", $jwt)->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');

        self::assertSame(['ada.new@camis.test'], EmailChange::query()->pluck('new_email')->all());
    }

    public function test_graphql_refuses_as_the_routes_do_and_shares_their_limits(): void
    {
        $ask = 'mutation { requestEmailChange(email: "x@camis.test", password: "wrong") { email } }';
        $this->graphql($ask)->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');
        $this->graphql($ask, StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'])->assertJsonPath('errors.0.extensions.code', 'FORBIDDEN');
        $jwt = $this->register('ada');
        $this->graphql($ask, $jwt)->assertJsonPath('errors.0.message', 'The provided current password is invalid');
        config(['camis-endpoints.ConfirmEmailChange.throttle_per_minute' => 1]);
        $this->confirm('x')->assertStatus(400);
        $this->graphql('mutation { confirmEmailChange(token: "x") { email } }')->assertJsonPath('errors.0.extensions.error.name', 'RateLimitError');
    }

    // ------------------------------------------------------------------------------- the admin

    public function test_an_administrator_reads_and_deletes_a_change_and_writes_none(): void
    {
        $this->asked('ada', 'ada.new@camis.test');
        $admin = AdminUser::forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $admin->assignRole('manager');
        $this->app['auth']->forgetGuards();
        $this->actingAs($admin, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
        $change = EmailChange::query()->sole();

        self::assertSame([true, true, false, false], array_map(fn (string $ability): bool => $admin->can($ability, $ability === 'create' ? EmailChange::class : $change), ['view', 'delete', 'create', 'update']));
        Livewire::test(ListEmailChanges::class)
            ->assertCanSeeTableRecords([$change])
            ->assertSee('ada.new@camis.test');
    }

    /** It lists people's new addresses: an administrator of no role that reads accounts sees none. */
    public function test_an_administrator_of_another_role_has_none_of_it(): void
    {
        $this->asked('ada', 'ada.new@camis.test');
        $change = EmailChange::query()->sole();
        $editor = AdminUser::forceCreate(['firstname' => 'Editor', 'email' => 'editor@example.test', 'is_active' => true]);
        $editor->assignRole(app(PermissionRegistrar::class)->getRoleClass()::firstOrCreate(['name' => 'Editor', 'guard_name' => 'web']));

        foreach (['viewAny', 'create', 'deleteAny'] as $ability) {
            self::assertFalse($editor->can($ability, EmailChange::class), $ability);
        }
        foreach (['view', 'update', 'delete'] as $ability) {
            self::assertFalse($editor->can($ability, $change), $ability);
        }
    }

    /** PHP reads the option's {} as an empty list, which is not the option when written back. */
    public function test_an_edit_in_the_content_type_builder_keeps_the_option(): void
    {
        $written = '{"version":1,"accounts":{"emailChange":{}},"contentTypes":[]}';

        $kept = json_decode(ContentTypeBuilderSchema::encode(json_decode($written, true)));

        self::assertEquals(new \stdClass(), $kept->accounts->emailChange);
        self::assertSame([], $kept->contentTypes);
    }
}
