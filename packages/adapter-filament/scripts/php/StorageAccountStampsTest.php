<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * The Strapi-storage layout signs and takes Strapi's own tokens, so it keeps to the stamps that the
 * generated Strapi project ends an account's sessions with (its src/accounts/sessions.ts): a token
 * of an older stamp is refused, and a change of the password or address here renews the stamp there
 * (issue #159). The tables are made as Strapi makes them. CI copies this into the app overlaid
 * with --storage strapi.
 */
class StorageAccountStampsTest extends TestCase
{
    private const SECRET = 'a secret of at least thirty-two bytes';

    private const PASSWORD = 'secret1';

    protected function setUp(): void
    {
        parent::setUp();
        config(['camis.jwt_secret' => self::SECRET]);
        Schema::dropAllTables();
        Schema::create('up_users', function (Blueprint $table): void {
            $table->increments('id');
            foreach (['document_id', 'username', 'email', 'provider', 'password', 'reset_password_token', 'confirmation_token', 'locale'] as $column) {
                $table->string($column)->nullable();
            }
            $table->boolean('confirmed')->nullable();
            $table->boolean('blocked')->nullable();
            foreach (['created_at', 'updated_at', 'published_at'] as $column) {
                $table->{DB::connection()->getDriverName() === 'sqlite' ? 'bigInteger' : 'dateTime'}($column)->nullable();
            }
            $table->integer('created_by_id')->nullable();
            $table->integer('updated_by_id')->nullable();
        });
        Schema::create('strapi_sessions', function (Blueprint $table): void {
            $table->increments('id');
            $table->string('user_id');
            $table->string('session_id');
            $table->string('origin');
        });
        DB::table('up_users')->insert([
            'id' => 7, 'username' => 'ada', 'email' => 'ada@example.test', 'provider' => 'local', 'confirmed' => true, 'blocked' => false,
            'password' => password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 4]),
        ]);
        Route::middleware(\App\Http\Middleware\StrapiJwtGuard::class)->get('/guarded', fn () => response()->json(['ok' => true]));
    }

    private static function stamps(?string $stamp = null): void
    {
        Schema::create('camis_account_stamps', function (Blueprint $table): void {
            $table->increments('id');
            $table->integer('account')->nullable()->unique();
            $table->string('stamp')->nullable();
        });
        if ($stamp !== null) {
            DB::table('camis_account_stamps')->insert(['account' => 7, 'stamp' => $stamp]);
        }
    }

    private static function stamp(): ?string
    {
        return DB::table('camis_account_stamps')->where('account', 7)->value('stamp');
    }

    private static function token(array $claims = []): string
    {
        return JWT::encode(['id' => 7, 'iat' => time(), 'exp' => time() + 60] + $claims, self::SECRET, 'HS256');
    }

    private function answered(string $token): int
    {
        return $this->withToken($token)->getJson('/guarded')->getStatusCode();
    }

    private function signIn(): string
    {
        return (string) $this->postJson('/api/auth/local', ['identifier' => 'ada', 'password' => self::PASSWORD])->assertOk()->json('jwt');
    }

    public function test_registration_refuses_an_address_strapi_would(): void
    {
        foreach (['"ada"@[127.0.0.1]', 'root@localhost', "\u{212A}ate@example.test"] as $address) {
            $answer = $this->postJson('/api/auth/local/register', ['username' => 'mallory', 'email' => $address, 'password' => 'secret1']);
            self::assertStringContainsString('email must be a valid email', (string) $answer->getContent());
        }
        self::assertSame(1, User::query()->count());
    }

    public function test_sign_ins_to_one_name_are_limited_where_the_setting_says(): void
    {
        config(['camis.sign_in_per_account_per_hour' => 2]);
        $from = fn (int $client, string $name) => $this->withServerVariables(['REMOTE_ADDR' => "10.1.{$client}.1"])
            ->postJson('/api/auth/local', ['identifier' => $name, 'password' => self::PASSWORD]);
        $from(1, 'ada')->assertOk();
        $from(2, 'ADA');
        $from(3, 'ada')->assertStatus(429);
        $from(4, 'ada@example.test')->assertOk();
    }

    public function test_a_name_counted_apart_from_the_account_it_finds_finds_none(): void
    {
        config(['camis.sign_in_per_account_per_hour' => 2]);
        // As MySQL's collation finds "ada" by it: the name stored is another than the one given.
        User::retrieved(function (User $user): void {
            $user->setRawAttributes(['username' => "ad\u{200b}a"] + $user->getAttributes(), true);
        });
        $this->postJson('/api/auth/local', ['identifier' => 'ada', 'password' => self::PASSWORD])->assertStatus(400);
        config(['camis.sign_in_per_account_per_hour' => 0]);
        $this->postJson('/api/auth/local', ['identifier' => 'ada', 'password' => self::PASSWORD])->assertOk();
    }

    /** @return list<string> */
    private static function queries(\Closure $work): array
    {
        $queries = [];
        DB::listen(function ($query) use (&$queries): void {
            $queries[] = $query->sql;
        });
        $work();

        return $queries;
    }

    public function test_a_request_asks_for_the_stamp_and_not_for_the_schema(): void
    {
        self::stamps('current');
        $token = self::token(['stamp' => 'current']);
        $queries = self::queries(fn () => self::assertSame(200, $this->answered($token)));
        self::assertCount(1, preg_grep('/camis_account_stamps/', $queries));
        self::assertSame([], array_values(preg_grep('/sqlite_master|information_schema|pg_class|pg_catalog/', $queries)));
    }

    /** A transaction that began before sees that the account's row was written, and fails, on PostgreSQL. */
    public function test_a_sign_in_writes_the_accounts_row_as_it_holds_it(): void
    {
        self::stamps('current');
        $queries = self::queries(fn () => $this->signIn());
        $written = preg_grep('/^update .up_users. set .id. = /', $queries);
        self::assertCount(in_array(DB::connection()->getDriverName(), ['sqlite', 'pgsql'], true) ? 1 : 0, $written);
        if (DB::connection()->getDriverName() === 'pgsql') {
            self::assertCount(1, preg_grep('/^SET TRANSACTION ISOLATION LEVEL READ COMMITTED$/', $queries));
        }
    }

    public function test_a_strapi_without_the_stamps_table_is_served_as_before(): void
    {
        self::assertSame(200, $this->answered($this->signIn()));
        self::assertObjectNotHasProperty('stamp', JWT::decode($this->signIn(), new Key(self::SECRET, 'HS256')));
        User::query()->sole()->forceFill(['email' => 'moved@example.test'])->save();
        self::assertFalse(Schema::hasTable('camis_account_stamps'));
    }

    public function test_only_a_token_of_the_accounts_stamp_is_taken(): void
    {
        self::stamps('current');
        self::assertSame(200, $this->answered(self::token(['stamp' => 'current'])));
        self::assertSame(401, $this->answered(self::token(['stamp' => 'earlier'])));
        self::assertSame(401, $this->answered(self::token()));
        self::assertSame(200, $this->answered($this->signIn()));
    }

    public function test_an_account_with_no_stamp_takes_only_a_token_that_carries_none(): void
    {
        self::stamps();
        self::assertSame(200, $this->answered(self::token()));
        self::assertSame(200, $this->answered($this->signIn()));
        self::assertSame(401, $this->answered(self::token(['stamp' => 'another'])));
    }

    public function test_a_credential_change_here_renews_the_stamp_and_ends_strapis_sessions(): void
    {
        self::stamps();
        DB::table('strapi_sessions')->insert([
            ['user_id' => '7', 'session_id' => 'a', 'origin' => 'users-permissions'],
            ['user_id' => '7', 'session_id' => 'b', 'origin' => 'admin'],
            ['user_id' => '8', 'session_id' => 'c', 'origin' => 'users-permissions'],
        ]);
        DB::table('up_users')->update(['reset_password_token' => 'a code']);
        $before = $this->signIn();

        User::query()->sole()->forceFill(['password' => password_hash('secret2', PASSWORD_BCRYPT, ['cost' => 4])])->save();

        $first = self::stamp();
        self::assertNotNull($first);
        self::assertSame(401, $this->answered($before));
        self::assertSame(['b', 'c'], DB::table('strapi_sessions')->orderBy('session_id')->pluck('session_id')->all());
        self::assertNull(DB::table('up_users')->value('reset_password_token'));

        User::query()->sole()->forceFill(['email' => 'moved@example.test'])->save();
        self::assertNotSame($first, self::stamp());
        self::assertSame(1, DB::table('camis_account_stamps')->count());
    }

    public function test_a_write_that_changes_neither_keeps_the_stamp(): void
    {
        self::stamps('current');
        User::query()->sole()->forceFill(['username' => 'countess', 'email' => 'ADA@example.test'])->save();
        self::assertSame('current', self::stamp());
    }

    public function test_a_sign_in_that_read_the_account_before_it_changed_is_refused(): void
    {
        self::stamps('current');
        $pending = true;
        User::retrieved(function () use (&$pending): void {
            if ($pending) {
                $pending = false;
                DB::table('up_users')->update(['password' => password_hash('secret2', PASSWORD_BCRYPT, ['cost' => 4])]);
                DB::table('camis_account_stamps')->update(['stamp' => 'next']);
            }
        });
        $this->postJson('/api/auth/local', ['identifier' => 'ada', 'password' => self::PASSWORD])->assertStatus(400);
        self::assertFalse($pending);
    }
}
