<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Users\Pages\CreateUser;
use App\Filament\Resources\Users\Pages\EditUser;
use App\Models\AdminUser;
use App\Models\User;
use App\Support\StrapiProviders;
use App\Support\StrapiUsers;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Livewire\Livewire;
use Spatie\Permission\Models\Permission;
use Tests\TestCase;

/**
 * The addresses an account may be given (issue #159), wherever one is written: registration, the
 * API's users, a provider's sign-in and the admin panel. Which they are is held to the vectors the
 * Strapi target shares (account-addresses.test.ts). An account that already has another keeps it.
 * CI copies this into the scaffolded app's tests/Feature, once per database.
 */
class AccountAddressesTest extends TestCase
{
    use RefreshDatabase;

    private const QUOTED = '"a.b"@[127.0.0.1]';

    private const KELVIN = "\u{212A}ate@example.test";

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
    }

    private static function account(string $email, string $provider = 'local'): User
    {
        return StrapiUsers::add(['username' => 'u'.bin2hex(random_bytes(4)), 'email' => $email, 'password' => Hash::make('secret1'), 'provider' => $provider, 'confirmed' => true]);
    }

    private function permitted(string ...$permissions): AdminUser
    {
        foreach ($permissions as $permission) {
            Permission::findOrCreate($permission);
        }
        $admin = AdminUser::forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $admin->givePermissionTo($permissions);
        $this->actingAs($admin, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));

        return $admin;
    }

    public function test_registration_refuses_an_address_no_mailer_or_database_reads_as_it_stands(): void
    {
        self::account('kate@example.test');
        foreach ([self::QUOTED, self::KELVIN, 'root@localhost', "\u{FF4B}ate@example.test"] as $address) {
            $this->postJson('/api/auth/local/register', ['username' => 'mallory', 'email' => $address, 'password' => 'secret1'])
                ->assertStatus(400)
                ->assertJsonPath('error.name', 'ValidationError')
                ->assertJsonPath('error.message', 'email must be a valid email')
                ->assertJsonPath('error.details.errors.0.path', ['email']);
        }
        self::assertSame(1, User::query()->count());
    }

    public function test_an_account_that_has_another_address_keeps_it_and_signs_in(): void
    {
        $user = self::account(self::QUOTED);
        $this->postJson('/api/auth/local', ['identifier' => self::QUOTED, 'password' => 'secret1'])->assertOk();
        self::assertSame(self::QUOTED, $user->fresh()->email);
    }

    public function test_the_api_checks_the_address_it_gives_an_account(): void
    {
        foreach (['user.create', 'user.update'] as $permission) {
            Permission::findOrCreate($permission);
        }
        $editor = self::account('editor@example.test');
        $editor->givePermissionTo(['user.create', 'user.update']);
        $token = $this->postJson('/api/auth/local', ['identifier' => 'editor@example.test', 'password' => 'secret1'])->json('jwt');
        $kate = self::account('kate@example.test');
        $quoted = self::account(self::QUOTED);
        $this->withToken($token);

        $role = \Spatie\Permission\Models\Role::query()->value('id');
        $this->postJson('/api/users', ['username' => 'new', 'email' => self::QUOTED, 'password' => 'secret1', 'role' => $role])
            ->assertStatus(400)->assertJsonPath('error.message', 'email must be a valid email');
        $this->putJson("/api/users/{$kate->id}", ['email' => self::QUOTED])
            ->assertStatus(400)->assertJsonPath('error.message', 'email must be a valid email');
        // It lowercases to the address the account has, and is not it.
        $this->putJson("/api/users/{$kate->id}", ['email' => self::KELVIN])->assertStatus(400);
        $this->putJson("/api/users/{$quoted->id}", ['email' => self::QUOTED, 'username' => 'renamed'])->assertOk();
        self::assertSame(['renamed', self::QUOTED], [$quoted->fresh()->username, $quoted->fresh()->email]);
    }

    public function test_a_provider_signs_in_no_account_whose_address_only_looks_like_its_own(): void
    {
        $answer = ['email' => '', 'username' => 'wumpus', 'discriminator' => '0042', 'verified' => true];
        Http::fake(['discord.com/api/users/@me' => function () use (&$answer) {
            return Http::response($answer);
        }]);
        $connect = function (string $email) use (&$answer): User {
            $answer['email'] = $email;

            return StrapiProviders::connect('discord', ['access_token' => 'token']);
        };
        $kate = self::account('kate@example.test', 'discord');
        $elodie = self::account('élodie@example.test', 'discord');

        self::assertTrue($connect('Kate@example.test')->is($kate));
        // An account that already has such an address goes on signing in.
        self::assertTrue($connect('Élodie@example.test')->is($elodie));
        foreach ([self::KELVIN, "k\u{E1}te@example.test", self::QUOTED] as $address) {
            try {
                $connect($address);
                self::fail("{$address} signed in");
            } catch (\RuntimeException $error) {
                self::assertSame('email must be a valid email', $error->getMessage());
            }
        }
        // MySQL finds élodie's account for it: a new account or a refusal, never that one.
        try {
            self::assertFalse($connect('elodie@example.test')->is($elodie));
        } catch (\RuntimeException $error) {
            self::assertSame('Email is already taken.', $error->getMessage());
        }
    }

    public function test_the_admin_panel_checks_it_and_leaves_an_account_the_one_it_has(): void
    {
        $this->permitted('user.read', 'user.create', 'user.update');
        Livewire::test(CreateUser::class)
            ->fillForm(['username' => 'carol', 'email' => 'root@localhost', 'password' => 'secret1'])
            ->call('create')
            ->assertHasFormErrors(['email']);
        $user = self::account('root@localhost');
        Livewire::test(EditUser::class, ['record' => $user->getKey()])
            ->fillForm(['username' => 'renamed'])
            ->call('save')
            ->assertHasNoFormErrors();
        self::assertSame(['renamed', 'root@localhost'], [$user->fresh()->username, $user->fresh()->email]);
        Livewire::test(EditUser::class, ['record' => $user->getKey()])
            ->fillForm(['email' => 'other@localhost'])
            ->call('save')
            ->assertHasFormErrors(['email']);
    }
}
