<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Casts\TrimmedText;
use App\Filament\Resources\PumpStations\Pages\CreateStation;
use App\Models\AdminUser;
use App\Models\Sensor;
use App\Models\Station;
use App\Models\User;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiMcpServer;
use Filament\Facades\Filament;
use Illuminate\Foundation\Http\Middleware\TrimStrings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * Texts stated as trimmed (the trimmed-texts fixture, issue #160): the Strapi API style, its MCP
 * tools and the admin form each take the white space and invisible characters off a text's ends
 * before its pattern, its length and its uniqueness are checked, and store it so; a blank one is no
 * value. The characters are the ones Laravel's Str::trim takes off. A pattern names characters
 * beyond U+FFFF. CI's text-columns job copies this into the scaffolded app's tests/Feature, once per
 * database.
 */
class TrimmedTextTest extends TestCase
{
    use RefreshDatabase;

    private const GRANTS = ['station.create', 'station.read', 'station.update', 'station.delete'];

    private const GIVEN = "\u{00A0}\u{200B} pump st\u{00E4}tion \u{FEFF}\u{3000}";

    private const KEPT = "pump st\u{00E4}tion";

    private string $jwt;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $user = User::factory()->create(['username' => 'writer']);
        $user->assignRole('authenticated');
        $this->jwt = $user->createToken('api')->plainTextToken;
    }

    private function api(array $data): TestResponse
    {
        return $this->withHeader('Authorization', 'Bearer '.$this->jwt)
            ->postJson('/api/pump-stations?populate=*', ['data' => $data]);
    }

    private function admin(): AdminUser
    {
        $admin = AdminUser::query()->forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $admin->givePermissionTo(self::GRANTS);

        return $admin;
    }

    private function form(array $state): \Livewire\Features\SupportTesting\Testable
    {
        $this->actingAs(AdminUser::query()->first() ?? $this->admin(), 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));

        return Livewire::test(CreateStation::class)->fillForm(['links' => [], ...$state])->call('create');
    }

    public function test_it_takes_off_the_characters_laravel_does(): void
    {
        $different = [];
        for ($code = 0; $code <= 0x10FFFF; $code++) {
            if ($code >= 0xD800 && $code <= 0xDFFF) {
                continue;
            }
            $character = mb_chr($code, 'UTF-8');
            $text = $character.'a'.$character;
            if (TrimmedText::of($text) !== Str::trim($text)) {
                $different[] = dechex($code);
            }
        }
        $this->assertSame([], $different);
    }

    public function test_the_api_trims_before_it_checks(): void
    {
        // Without the middleware Laravel trims every request's strings with, which an app may drop.
        $this->withoutMiddleware(TrimStrings::class);
        $this->api([
            'title' => self::GIVEN,
            'note' => ' 1234 ',
            'contact' => " ada@example.test\u{200B}",
            'raw' => ' raw ',
            'seo' => ['heading' => ' heading '],
            'links' => [['label' => "\u{2060}label "]],
        ])
            ->assertStatus(201)
            ->assertJsonPath('data.title', self::KEPT)
            ->assertJsonPath('data.note', '1234')
            ->assertJsonPath('data.contact', 'ada@example.test')
            ->assertJsonPath('data.raw', ' raw ')
            ->assertJsonPath('data.seo.heading', 'heading')
            ->assertJsonPath('data.links.0.label', 'label');
        $this->api(['title' => 'a', 'note' => '12345'])
            ->assertStatus(400)
            ->assertJsonPath('error.details.errors.0.path', ['note']);
    }

    public function test_a_blank_text_is_no_value(): void
    {
        $this->withoutMiddleware(TrimStrings::class);
        $this->api(['title' => " \u{200B} "])
            ->assertStatus(400)
            ->assertJsonPath('error.details.errors.0.path', ['title']);
        $this->api(['title' => 'a', 'links' => [['label' => "\u{00A0}"]]])
            ->assertStatus(400)
            ->assertJsonPath('error.details.errors.0.path', ['links', '0', 'label']);
        $this->api(['title' => 'a', 'note' => " \u{00A0}"])->assertStatus(201);
        $this->assertNull(Station::query()->sole()->note);
    }

    public function test_a_unique_text_is_compared_as_it_is_stored(): void
    {
        $this->withoutMiddleware(TrimStrings::class);
        $this->api(['title' => 'a', 'code' => 'A1'])->assertStatus(201);
        $this->api(['title' => 'b', 'code' => " A1\u{200B}"])
            ->assertStatus(400)
            ->assertJsonPath('error.details.errors.0.path', ['code']);
    }

    public function test_a_put_finds_the_entry_its_key_names_once_trimmed(): void
    {
        $this->withoutMiddleware(TrimStrings::class);
        $put = fn (string $key, string $label): TestResponse => $this
            ->withHeader('Authorization', 'Bearer '.$this->jwt)
            ->putJson('/api/sensors/'.rawurlencode($key), ['data' => ['label' => $label]]);
        foreach ([' K1', ' K1', 'K1', "K1\u{200B}"] as $at => $key) {
            $put($key, "label {$at}")
                ->assertStatus(200)
                ->assertJsonPath('data.serial', 'K1')
                ->assertJsonPath('data.label', "label {$at}");
        }
        $this->assertSame(['K1'], Sensor::query()->pluck('serial')->all());
        $put(" \u{00A0}", 'none')->assertStatus(404);
        $this->assertSame(1, Sensor::query()->count());
    }

    public function test_the_admin_form_trims_before_it_checks(): void
    {
        $this->form([
            'title' => self::GIVEN,
            'code' => ' A1 ',
            'note' => ' 1234 ',
            'contact' => " ada@example.test\u{00A0}",
            'seo_heading' => ' heading ',
            'mood' => '😀😎',
            'links' => [['label' => "\u{2060}label "]],
        ])->assertHasNoFormErrors();
        $made = Station::query()->sole();
        $this->assertSame(
            [self::KEPT, 'A1', '1234', 'ada@example.test', 'heading', '😀😎', ['label']],
            [$made->title, $made->code, $made->note, $made->contact, $made->seo_heading, $made->mood, $made->links->pluck('label')->all()],
        );
    }

    public function test_the_admin_form_refuses_what_the_api_does(): void
    {
        Station::query()->create(['title' => 'a', 'code' => 'A1']);
        $this->form(['title' => " \u{200B} ", 'code' => ' A1 ', 'note' => ' 12345 ', 'mood' => '😏'])
            ->assertHasFormErrors(['title', 'code', 'note', 'mood']);
        $this->form(['title' => 'pump 1'])->assertHasFormErrors(['title']);
        $this->assertSame(1, Station::query()->count());
    }

    public function test_the_mcp_tools_store_a_trimmed_text(): void
    {
        $owner = $this->admin();
        ['token' => $token] = StrapiAdminTokens::create($owner, ['name' => 'mcp', 'admin_permissions' => self::GRANTS]);
        $answer = (new StrapiMcpServer($token, $owner))->handle([
            'jsonrpc' => '2.0',
            'id' => 1,
            'method' => 'tools/call',
            'params' => ['name' => 'create_station', 'arguments' => ['data' => ['title' => self::GIVEN]]],
        ]);
        $this->assertArrayNotHasKey('isError', $answer['result'], json_encode($answer) ?: '');
        $this->assertSame(self::KEPT, Station::query()->sole()->title);
    }

    public function test_a_pattern_names_characters_beyond_the_basic_plane(): void
    {
        $this->api(['title' => 'a', 'mood' => '😀😎'])->assertStatus(201)->assertJsonPath('data.mood', '😀😎');
        foreach (['😏', 'a', '😀a'] as $mood) {
            $this->api(['title' => 'a', 'mood' => $mood])
                ->assertStatus(400)
                ->assertJsonPath('error.details.errors.0.path', ['mood']);
        }
    }

    public function test_whatever_writes_the_model_stores_it_trimmed(): void
    {
        $made = Station::query()->create(['title' => self::GIVEN, 'note' => ' ']);
        $made->refresh();
        $this->assertSame([self::KEPT, null], [$made->title, $made->note]);
    }
}
