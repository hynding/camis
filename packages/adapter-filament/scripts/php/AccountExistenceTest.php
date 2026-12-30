<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Auth\Events\Registered;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * With CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE on and email confirmation on, no answer of the auth routes
 * tells a caller whether an address has an account (issue #140): registering an address with a
 * password of the caller's own and then signing in with it answered "Your account email is not
 * confirmed" for a new address and "Invalid identifier or password" for a registered one. CI's
 * strapi-api job copies this into the scaffolded app's tests/Feature, once per database.
 */
class AccountExistenceTest extends TestCase
{
    use RefreshDatabase;

    /** The password a stranger registers someone's address with. */
    private const CHOSEN = 'chosen-password';

    /** The password of an account the stranger does not know. */
    private const OWN = 'own-password';

    private const RATE = 3;

    private static int $client = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        config([
            'camis.auth_throttle_per_minute' => 100,
            'camis.users_permissions.auth_address_throttle_per_minute' => 100,
            'camis.users_permissions.hide_account_existence' => true,
            'camis.users_permissions.advanced.email_confirmation' => true,
            'mail.from.address' => 'hello@example.test',
        ]);
        self::forgetMails();
    }

    /** An account as an administrator or an earlier sign-up left it. */
    private static function account(string $username, bool $confirmed = true, bool $blocked = false): User
    {
        return User::forceCreate(['name' => $username, 'username' => $username, 'email' => "{$username}@example.test", 'password' => Hash::make(self::OWN), 'provider' => 'local', 'confirmed' => $confirmed, 'blocked' => $blocked]);
    }

    /** As a fresh request finds the app: StrapiCredentials switches the default guard. */
    private function freshRequest(): void
    {
        $this->app['auth']->shouldUse('web');
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();
        $this->withCredentials = false;
    }

    /** A request from a client address of its own, so no throttle bucket is shared unless asked. */
    private function request(string $method, string $path, array $body = [], ?string $address = null): TestResponse
    {
        self::$client++;
        $this->freshRequest();

        return $this->withServerVariables(['REMOTE_ADDR' => $address ?? '10.40.'.intdiv(self::$client, 250).'.'.(self::$client % 250)])
            ->json($method, $path, $body);
    }

    private function signIn(string $identifier, string $password, ?string $address = null): TestResponse
    {
        return $this->request('POST', '/api/auth/local', ['identifier' => $identifier, 'password' => $password], $address);
    }

    private function register(string $username, string $email, string $password = self::CHOSEN, array $more = []): TestResponse
    {
        return $this->request('POST', '/api/auth/local/register', ['username' => $username, 'email' => $email, 'password' => $password, ...$more]);
    }

    /** An answer as a client reads it: status, the body byte for byte, and every header but Date. */
    private static function answer(TestResponse $response): array
    {
        $headers = $response->headers->all();
        unset($headers['date']);
        ksort($headers);

        return ['status' => $response->status(), 'body' => $response->getContent(), 'headers' => $headers];
    }

    /** The answer to a password that is not the account's. */
    private function wrongPassword(): array
    {
        return self::answer($this->signIn('alice@example.test', 'not-the-password'));
    }

    private static function mails(): array
    {
        return array_map(
            fn ($sent): array => [$sent->getEnvelope()->getRecipients()[0]->getAddress(), $sent->getOriginalMessage()->getSubject()],
            Mail::mailer('array')->getSymfonyTransport()->messages()->all(),
        );
    }

    private static function forgetMails(): void
    {
        Mail::mailer('array')->getSymfonyTransport()->flush();
    }

    /**
     * The issue's sequence: a stranger registers a new address and a registered one with a
     * password of their own, then signs in as each with it. Both, and an unknown address, answer as
     * a wrong password does, byte for byte, by address or by username.
     */
    public function test_a_sign_in_before_confirming_answers_as_a_wrong_password_and_an_unknown_address(): void
    {
        self::account('alice');
        $wrong = $this->wrongPassword();
        self::assertSame(400, $wrong['status']);
        self::assertSame('{"data":null,"error":{"status":400,"name":"ValidationError","message":"Invalid identifier or password","details":{}}}', $wrong['body']);

        $new = $this->register('carol', 'carol@example.test')->assertOk();
        $taken = $this->register('alice2', 'alice@example.test')->assertOk();
        self::assertSame([$new->status(), ['sent' => true]], [$taken->status(), array_diff_key($taken->json(), ['email' => 0])]);
        self::assertFalse((bool) User::query()->where('username', 'carol')->value('confirmed'));

        foreach (['carol@example.test', 'carol', 'CAROL@example.test', 'alice@example.test', 'nobody@example.test', 'nobody'] as $identifier) {
            self::assertSame($wrong, self::answer($this->signIn($identifier, self::CHOSEN)), "signing in as {$identifier}");
        }
        // The registered account kept its own password.
        $this->signIn('alice@example.test', self::OWN)->assertOk()->assertJsonStructure(['jwt', 'user']);
    }

    /** GraphQL's login runs REST's controller, and so answers alike too. */
    public function test_graphql_sign_in_before_confirming_answers_as_an_unknown_address(): void
    {
        $this->register('carol', 'carol@example.test')->assertOk();
        $login = fn (string $identifier): array => self::answer($this->request('POST', '/graphql', ['query' => sprintf('mutation { login(input: { identifier: "%s", password: "%s" }) { jwt } }', $identifier, self::CHOSEN)]));
        $unknown = $login('nobody@example.test');
        self::assertStringContainsString('Invalid identifier or password', $unknown['body']);
        self::assertSame($unknown, $login('carol@example.test'));
    }

    /** With the setting off the answer is Strapi's own, which says the account waits on its email. */
    public function test_with_accounts_shown_an_unconfirmed_account_is_told_so(): void
    {
        config(['camis.users_permissions.hide_account_existence' => false]);
        $this->register('carol', 'carol@example.test')->assertOk()->assertJsonPath('user.confirmed', false);
        $this->signIn('carol@example.test', self::CHOSEN)->assertStatus(400)
            ->assertJsonPath('error.name', 'ApplicationError')->assertJsonPath('error.message', 'Your account email is not confirmed');
    }

    /**
     * Nothing in a refused sign-in says to confirm: the client tells every refused sign-in to look
     * for the confirmation mail, which the resend sends again with the answer it gives any address.
     * Once confirmed, the account signs in.
     */
    public function test_the_confirmation_mail_can_be_sent_again_and_a_confirmed_account_signs_in(): void
    {
        $this->register('carol', 'carol@example.test')->assertOk();
        $this->signIn('carol@example.test', self::CHOSEN)->assertStatus(400);
        self::assertSame([['carol@example.test', 'Account confirmation']], self::mails());

        $resent = $this->request('POST', '/api/auth/send-email-confirmation', ['email' => 'carol@example.test'])->assertOk();
        $unknown = $this->request('POST', '/api/auth/send-email-confirmation', ['email' => 'nobody@example.test'])->assertOk();
        self::assertSame(array_diff_key($unknown->json(), ['email' => 0]), array_diff_key($resent->json(), ['email' => 0]));
        self::assertSame([['carol@example.test', 'Account confirmation'], ['carol@example.test', 'Account confirmation']], self::mails());

        $token = (string) User::query()->where('username', 'carol')->value('confirmation_token');
        $this->request('GET', '/api/auth/email-confirmation?confirmation='.$token)->assertRedirect();
        $this->signIn('carol@example.test', self::CHOSEN)->assertOk()->assertJsonPath('user.confirmed', true);
    }

    /**
     * A blocked account's own error comes only after its own password, which a stranger cannot
     * set: a registration leaves an existing account's password alone, and one that makes a new
     * account blocked (a project allowing `blocked` on registration) makes it unconfirmed too,
     * which answers first.
     */
    public function test_a_blocked_account_is_told_apart_only_with_its_own_password(): void
    {
        self::account('alice');
        self::account('bob', blocked: true);
        self::account('erin', confirmed: false, blocked: true);
        $wrong = $this->wrongPassword();
        self::assertSame($wrong, self::answer($this->signIn('bob@example.test', 'not-the-password')));
        self::assertSame($wrong, self::answer($this->signIn('erin@example.test', self::OWN)));

        config(['camis.users_permissions.register.allowed_fields' => ['blocked']]);
        $this->register('carol', 'carol@example.test', more: ['blocked' => true])->assertOk();
        self::assertTrue((bool) User::query()->where('username', 'carol')->value('blocked'));
        self::assertSame($wrong, self::answer($this->signIn('carol@example.test', self::CHOSEN)));

        $this->signIn('bob@example.test', self::OWN)->assertStatus(400)
            ->assertJsonPath('error.name', 'ApplicationError')->assertJsonPath('error.message', 'Your account has been blocked by an administrator');
    }

    /**
     * users-permissions' register.allowedFields stores each allowed key on the account, as Strapi
     * does: here the app's own `name` column (else the username). A key with no column on users
     * is taken and not stored.
     */
    public function test_an_allowed_register_field_is_stored_on_the_account(): void
    {
        config(['camis.users_permissions.register.allowed_fields' => ['name', 'nickname']]);
        $this->register('dana', 'dana@example.test', more: ['name' => 'Dana Reyes', 'nickname' => 'D'])->assertOk();
        self::assertSame('Dana Reyes', User::query()->where('username', 'dana')->value('name'));
        $this->register('eli', 'eli@example.test')->assertOk();
        self::assertSame('eli', User::query()->where('username', 'eli')->value('name'));
    }

    /**
     * The sign-in turn is taken for the name given before any lookup, so a refused sign-in to an
     * account waiting on its email counts one turn, as a wrong password and an unknown name do.
     */
    public function test_a_refused_unconfirmed_sign_in_counts_as_a_failed_attempt(): void
    {
        config(['camis.auth_throttle_per_minute' => self::RATE, 'camis.users_permissions.auth_address_throttle_per_minute' => 100]);
        self::account('alice');
        $this->register('carol', 'carol@example.test')->assertOk();
        $statuses = function (string $identifier, string $password, string $address): array {
            return array_map(fn (): int => $this->signIn($identifier, $password, $address)->status(), range(0, self::RATE));
        };
        $throttled = [...array_fill(0, self::RATE, 400), 429];
        self::assertSame($throttled, $statuses('carol@example.test', self::CHOSEN, '10.41.0.1'));
        self::assertSame($throttled, $statuses('alice@example.test', 'not-the-password', '10.41.0.2'));
        self::assertSame($throttled, $statuses('nobody@example.test', self::CHOSEN, '10.41.0.3'));
    }

    /**
     * Each sign-in checks exactly one hash, at the configured cost, whatever it finds: a wrong
     * password, no account, an account waiting on its email or a blocked one; none hashes again.
     */
    public function test_every_refused_sign_in_checks_one_hash(): void
    {
        self::account('alice');
        self::account('bob', blocked: true);
        $this->register('carol', 'carol@example.test')->assertOk();
        $tally = new \ArrayObject(['make' => 0, 'check' => 0]);
        app('hash')->extend('counting', fn () => new class ((array) config('hashing.bcrypt'), $tally) extends \Illuminate\Hashing\BcryptHasher {
            public function __construct(array $options, private \ArrayObject $tally)
            {
                parent::__construct($options);
            }

            public function make(#[\SensitiveParameter] $value, array $options = []): string
            {
                $this->tally['make']++;

                return parent::make($value, $options);
            }

            public function check(#[\SensitiveParameter] $value, $hashedValue, array $options = []): bool
            {
                $matches = parent::check($value, $hashedValue, $options);
                $this->tally['check']++;

                return $matches;
            }
        });
        config(['hashing.driver' => 'counting']);
        app('hash')->forgetDrivers();
        // The stand-in hash an unknown name is checked against is made once per hashing config.
        $this->signIn('nobody@example.test', self::CHOSEN)->assertStatus(400);
        foreach ([['alice@example.test', 'not-the-password'], ['nobody@example.test', self::CHOSEN], ['carol@example.test', self::CHOSEN], ['bob@example.test', self::OWN]] as [$identifier, $password]) {
            $tally['make'] = $tally['check'] = 0;
            $this->signIn($identifier, $password)->assertStatus(400);
            self::assertSame(['make' => 0, 'check' => 1], $tally->getArrayCopy(), "signing in as {$identifier}");
        }
    }

    /**
     * At a production cost an account waiting on its email takes as long to refuse its right
     * password as a wrong password takes: medians of several tries, within a factor that
     * wall-clock noise does not reach.
     */
    public function test_a_refused_unconfirmed_sign_in_takes_as_long_as_a_wrong_password(): void
    {
        config(['hashing.bcrypt.rounds' => 11]);
        app('hash')->forgetDrivers();
        self::account('alice');
        $this->register('carol', 'carol@example.test')->assertOk();
        $median = function (string $identifier, string $password): float {
            $times = [];
            for ($i = 0; $i < 5; $i++) {
                $started = hrtime(true);
                $this->signIn($identifier, $password)->assertStatus(400);
                $times[] = hrtime(true) - $started;
            }
            sort($times);

            return (float) $times[2];
        };
        $median('alice@example.test', 'not-the-password');
        $wrong = $median('alice@example.test', 'not-the-password');
        $unconfirmed = $median('carol@example.test', self::CHOSEN);
        self::assertGreaterThan(0.5, $unconfirmed / $wrong, "unconfirmed: {$unconfirmed}ns, wrong password: {$wrong}ns");
        self::assertLessThan(2.0, $unconfirmed / $wrong, "unconfirmed: {$unconfirmed}ns, wrong password: {$wrong}ns");
    }

    /**
     * The other routes that name an address answer a registered, unconfirmed, blocked and unknown
     * one alike (the address each echoes aside), and those that take a code answer a used code as
     * an unknown one.
     */
    public function test_recovery_the_resend_and_the_codes_answer_every_address_alike(): void
    {
        self::account('alice');
        self::account('bob', blocked: true);
        $this->register('carol', 'carol@example.test')->assertOk();
        $alike = function (string $path, string $echoed) {
            $answers = [];
            foreach (['alice', 'bob', 'carol', 'nobody'] as $name) {
                $answer = self::answer($this->request('POST', $path, ['email' => strtoupper($name).'@example.test']));
                $answer['body'] = str_replace("{$name}@example.test", $echoed, $answer['body']);
                $answers[$name] = $answer;
            }
            foreach ($answers as $name => $answer) {
                self::assertSame($answers['nobody'], $answer, "{$path} for {$name}");
            }

            return $answers['nobody'];
        };
        self::assertSame('{"ok":true}', $alike('/api/auth/forgot-password', '')['body']);
        self::assertSame('{"email":"x","sent":true}', $alike('/api/auth/send-email-confirmation', 'x')['body']);

        $token = (string) User::query()->where('username', 'carol')->value('confirmation_token');
        $this->request('GET', '/api/auth/email-confirmation?confirmation='.$token)->assertRedirect();
        $used = self::answer($this->request('GET', '/api/auth/email-confirmation?confirmation='.$token));
        self::assertSame(400, $used['status']);
        self::assertSame(self::answer($this->request('GET', '/api/auth/email-confirmation?confirmation=no-such-code')), $used);

        $reset = fn (string $code): array => self::answer($this->request('POST', '/api/auth/reset-password', ['code' => $code, 'password' => 'next-password', 'passwordConfirmation' => 'next-password']));
        self::assertSame($reset('no-such-code'), $reset('another-code'));
    }

    /**
     * An address registered again in another case is the registered one, and one with spaces
     * around it is no address: each answers as the same request for a new address does.
     */
    public function test_a_registered_address_in_another_case_or_with_spaces_answers_as_a_new_one(): void
    {
        self::account('alice');
        $body = fn (TestResponse $response): array => [$response->status(), array_diff_key((array) $response->json(), ['email' => 0])];
        self::assertSame($body($this->register('dave', 'dave@example.test')), $body($this->register('alice2', 'Alice@Example.TEST')));
        $spaced = fn (string $email): array => self::answer($this->register('erin', $email));
        $refused = $spaced(' nobody@example.test ');
        self::assertSame(400, $refused['status']);
        self::assertSame(str_replace('nobody', 'alice', $refused['body']), $spaced(' alice@example.test ')['body']);
        self::assertSame(['alice', 'dave'], User::query()->orderBy('username')->pluck('username')->all());
        self::assertTrue(Hash::check(self::OWN, (string) User::query()->where('username', 'alice')->value('password')));
    }

    /**
     * A sign-up fires Laravel's Registered event once the account is made, so the app's own
     * listeners (a welcome, its own verification mail) run as for any Laravel sign-up. An address
     * already taken makes no account and fires nothing.
     */
    public function test_a_sign_up_fires_registered_and_a_taken_address_does_not(): void
    {
        Event::fake([Registered::class]);
        $this->register('fay', 'fay@example.test')->assertOk();
        Event::assertDispatched(Registered::class, fn (Registered $event): bool => $event->user->email === 'fay@example.test');
        $this->register('gus', 'fay@example.test')->assertOk();
        Event::assertDispatchedTimes(Registered::class, 1);
    }
}
