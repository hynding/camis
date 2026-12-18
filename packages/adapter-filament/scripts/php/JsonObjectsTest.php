<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Layouts\Pages\CreateLayout;
use App\Models\AdminUser;
use App\Models\Layout;
use App\Models\User;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * A json field answers the JSON value it stored (the json-objects fixture, issue #139): an empty
 * object stays an object and an empty list a list, as does an object whose keys run 0, 1, ..., at
 * any depth, in a create's and an update's answer and in a single and a list read, and in a json
 * field held by a component, a repeatable's item, a repeatable inside one, a dynamic zone's item and
 * a draft's published version. Bodies are sent as JSON text, as a client sends them: a PHP array
 * cannot say which of `{}` and `[]` it means. MySQL's JSON column keeps its own key order, so the
 * order of an object's keys is asserted on SQLite and PostgreSQL only. CI's json-objects job copies
 * this into the scaffolded app's tests/Feature, once per database.
 */
class JsonObjectsTest extends TestCase
{
    use RefreshDatabase;

    /** Each value a json field may hold, as its JSON text. */
    private const VALUES = [
        'an empty object' => '{}',
        'an empty list' => '[]',
        'objects nested empty' => '{"z":1,"modules":{},"a":{"y":{},"b":2}}',
        'lists nested empty' => '{"items":[],"more":{"list":[]}}',
        'a mix in a list' => '[{},[],{"a":[]},[{}],"s",1,true,null]',
        'keys that look like indexes' => '{"0":"a","1":"b"}',
        'keys that look like indexes, nested' => '[{"0":{}},{"1":"b","0":"a"}]',
        'a list of empty objects' => '[{},{},{}]',
        'deep' => '{"a":{"b":{"c":{"d":{"e":{}}}}},"f":[[[{}]]],"g":[[[]]]}',
        'a string' => '"text"',
        'a number' => '42',
        'null' => 'null',
    ];

    private const DEEP = 'populate[frame][populate]=*&populate[panels][populate]=*&populate[blocks][on][shared.panel][populate]=*';

    private string $jwt;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $user = User::factory()->create(['username' => 'maker']);
        $user->assignRole('authenticated');
        $this->jwt = $user->createToken('api')->plainTextToken;
    }

    /** A request whose body is `{"data": <$data>}`, $data being JSON text. */
    private function send(string $method, string $uri, ?string $data = null): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->call($method, '/api/'.$uri, [], [], [], [
            'HTTP_AUTHORIZATION' => 'Bearer '.$this->jwt,
            'HTTP_ACCEPT' => 'application/json',
            'CONTENT_TYPE' => 'application/json',
        ], $data === null ? null : '{"data":'.$data.'}');
    }

    /** The answer's value at $path (keys, and indexes into lists), decoded with its objects kept. */
    private static function at(TestResponse $response, array $path): mixed
    {
        $value = json_decode((string) $response->getContent(), false, 512, JSON_THROW_ON_ERROR);
        foreach ($path as $segment) {
            $value = is_int($segment) ? $value[$segment] : $value->{$segment};
        }

        return $value;
    }

    /** $value with every object's keys sorted, as text: a value's kinds, not its key order. */
    private static function canonical(mixed $value): string
    {
        $sorted = function (mixed $v) use (&$sorted): mixed {
            if (is_array($v)) {
                return array_map($sorted, $v);
            }
            if (! $v instanceof \stdClass) {
                return $v;
            }
            $members = get_object_vars($v);
            ksort($members, SORT_STRING);

            return (object) array_map($sorted, $members);
        };

        return (string) json_encode($sorted($value), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    private function assertJsonAt(string $expected, TestResponse $response, array $path, string $label): void
    {
        $actual = self::at($response, $path);
        $this->assertSame(self::canonical(json_decode($expected)), self::canonical($actual), $label);
        if (DB::connection()->getDriverName() !== 'mysql') {
            $this->assertSame($expected, json_encode($actual, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "{$label}, key order");
        }
    }

    /** The row of $documentId in a list read. */
    private static function listed(TestResponse $response, string $documentId): int
    {
        foreach (self::at($response, ['data']) as $index => $row) {
            if ($row->documentId === $documentId) {
                return $index;
            }
        }
        self::fail("{$documentId} is not listed");
    }

    public function test_a_create_answer_and_each_read_keep_the_value_sent(): void
    {
        foreach (self::VALUES as $label => $json) {
            $made = $this->send('POST', 'layouts', '{"title":"T","value":'.$json.'}')->assertCreated();
            $this->assertJsonAt($json, $made, ['data', 'value'], "{$label}, created");
            $id = self::at($made, ['data', 'documentId']);

            $this->assertJsonAt($json, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', 'value'], "{$label}, read");
            $list = $this->send('GET', 'layouts?pagination[pageSize]=100')->assertOk();
            $this->assertJsonAt($json, $list, ['data', self::listed($list, $id), 'value'], "{$label}, listed");
        }
    }

    public function test_an_update_answer_and_each_read_keep_the_value_sent(): void
    {
        $id = self::at($this->send('POST', 'layouts', '{"title":"T","value":"start"}')->assertCreated(), ['data', 'documentId']);

        foreach (self::VALUES as $label => $json) {
            $this->assertJsonAt($json, $this->send('PUT', "layouts/{$id}", '{"value":'.$json.'}')->assertOk(), ['data', 'value'], "{$label}, updated");
            $this->assertJsonAt($json, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', 'value'], "{$label}, read");
        }
    }

    /** An update from a value to one PHP's arrays cannot tell from it is written, not taken for no change. */
    public function test_an_update_between_an_empty_object_and_an_empty_list_is_written(): void
    {
        $id = self::at($this->send('POST', 'layouts', '{"title":"T","value":[]}')->assertCreated(), ['data', 'documentId']);

        foreach (['{}', '[]', '{"a":[]}', '{"a":{}}', '[[]]', '[{}]', '{"0":"a"}', '["a"]'] as $json) {
            $this->assertJsonAt($json, $this->send('PUT', "layouts/{$id}", '{"value":'.$json.'}')->assertOk(), ['data', 'value'], "{$json}, updated");
            $this->assertJsonAt($json, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', 'value'], "{$json}, read");
        }
    }

    public function test_a_json_field_in_components_repeatables_and_a_dynamic_zone_keeps_the_value_sent(): void
    {
        $a = '{"z":1,"modules":{},"a":{"y":{},"b":2}}';
        $b = '[{},{"0":"x"},[]]';
        $panel = fn (string $settings, string $state): string => '{"label":"P","settings":'.$settings.',"tabs":[{"state":'.$state.'},{"state":{}}]}';
        $body = '{"title":"T","value":{},"frame":'.$panel($a, $b).',"panels":['.$panel($b, $a).','.$panel('{}', '[]').']'
            .',"blocks":[{"__component":"shared.panel","label":"Z","settings":'.$a.',"tabs":[{"state":'.$b.'}]}]}';

        $made = $this->send('POST', 'layouts?'.self::DEEP, $body)->assertCreated();
        $id = self::at($made, ['data', 'documentId']);
        $updated = $this->send('PUT', "layouts/{$id}?".self::DEEP, $body)->assertOk();
        $read = $this->send('GET', "layouts/{$id}?".self::DEEP)->assertOk();
        $list = $this->send('GET', 'layouts?'.self::DEEP)->assertOk();
        foreach (['created' => [$made, ['data']], 'updated' => [$updated, ['data']], 'read' => [$read, ['data']], 'listed' => [$list, ['data', self::listed($list, $id)]]] as $how => [$response, $row]) {
            $this->assertJsonAt('{}', $response, [...$row, 'value'], "value, {$how}");
            $this->assertJsonAt($a, $response, [...$row, 'frame', 'settings'], "frame.settings, {$how}");
            $this->assertJsonAt($b, $response, [...$row, 'frame', 'tabs', 0, 'state'], "frame.tabs[0].state, {$how}");
            $this->assertJsonAt('{}', $response, [...$row, 'frame', 'tabs', 1, 'state'], "frame.tabs[1].state, {$how}");
            $this->assertJsonAt($b, $response, [...$row, 'panels', 0, 'settings'], "panels[0].settings, {$how}");
            $this->assertJsonAt($a, $response, [...$row, 'panels', 0, 'tabs', 0, 'state'], "panels[0].tabs[0].state, {$how}");
            $this->assertJsonAt('{}', $response, [...$row, 'panels', 1, 'settings'], "panels[1].settings, {$how}");
            $this->assertJsonAt('[]', $response, [...$row, 'panels', 1, 'tabs', 0, 'state'], "panels[1].tabs[0].state, {$how}");
            $this->assertJsonAt('{}', $response, [...$row, 'panels', 1, 'tabs', 1, 'state'], "panels[1].tabs[1].state, {$how}");
            $this->assertJsonAt($a, $response, [...$row, 'blocks', 0, 'settings'], "blocks[0].settings, {$how}");
            $this->assertJsonAt($b, $response, [...$row, 'blocks', 0, 'tabs', 0, 'state'], "blocks[0].tabs[0].state, {$how}");
        }
    }

    /** A component, an item and a zone's item that are `{}` are still empty, not taken for json values. */
    public function test_an_empty_component_item_and_list_are_read_as_before(): void
    {
        $made = $this->send('POST', 'layouts?'.self::DEEP, '{"title":"T","frame":{},"panels":[{}],"blocks":[]}')->assertCreated();

        $made->assertJsonPath('data.frame', null)
            ->assertJsonCount(1, 'data.panels')
            ->assertJsonPath('data.panels.0.settings', null)
            ->assertJsonPath('data.panels.0.tabs', [])
            ->assertJsonPath('data.blocks', []);
    }

    public function test_a_published_version_and_its_draft_keep_the_value_sent(): void
    {
        $json = '{"z":1,"modules":{},"a":{"y":{},"b":[]}}';
        $made = $this->send('POST', 'boards', '{"title":"B","value":'.$json.'}')->assertCreated();
        $this->assertJsonAt($json, $made, ['data', 'value'], 'created');
        $id = self::at($made, ['data', 'documentId']);
        $this->assertJsonAt($json, $this->send('GET', "boards/{$id}")->assertOk(), ['data', 'value'], 'published');
        $this->assertJsonAt($json, $this->send('GET', "boards/{$id}?status=draft")->assertOk(), ['data', 'value'], 'draft');

        $this->assertJsonAt('{}', $this->send('PUT', "boards/{$id}?status=draft", '{"value":{}}')->assertOk(), ['data', 'value'], 'draft updated');
        $this->assertJsonAt($json, $this->send('GET', "boards/{$id}")->assertOk(), ['data', 'value'], 'still published');
        $this->assertJsonAt('{}', $this->send('PUT', "boards/{$id}", '{"value":{}}')->assertOk(), ['data', 'value'], 'updated and published');
        $this->assertJsonAt('{}', $this->send('GET', "boards/{$id}")->assertOk(), ['data', 'value'], 'published again');
    }

    /** A json field stating maxBytes (32) refuses a value whose UTF-8 JSON is longer, and keeps the value it had. */
    public function test_a_json_value_over_its_max_bytes_is_refused_and_nothing_is_written(): void
    {
        $fits = '{"a":"éééééééééééé"}';
        $made = $this->send('POST', 'layouts', '{"title":"T","limits":'.$fits.'}')->assertCreated();
        $id = self::at($made, ['data', 'documentId']);
        $over = '{"a":"ééééééééééééé"}';

        $this->send('POST', 'layouts', '{"title":"U","limits":'.$over.'}')
            ->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', 'limits must be at most 32 bytes as JSON');
        $this->send('PUT', "layouts/{$id}", '{"limits":'.$over.'}')->assertStatus(400);
        $this->send('PUT', "layouts/{$id}", '{"frame":{"caps":'.$over.'}}')
            ->assertStatus(400)
            ->assertJsonPath('error.message', 'frame.caps must be at most 32 bytes as JSON');

        $this->assertSame(1, DB::table('layouts')->count());
        $this->assertJsonAt($fits, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', 'limits'], 'kept');
    }

    /** maxBytes counts an object as the object sent, even where its keys run 0, 1, ...; the value stays an object. */
    public function test_an_object_keyed_0_1_is_counted_and_kept_as_the_object_sent(): void
    {
        // 38 bytes as an object, 30 as the list PHP would decode it to.
        $over = '{"0":"aaaaaaaaaaaa","1":"bbbbbbbbbbb"}';
        $this->send('POST', 'layouts', '{"title":"U","limits":'.$over.'}')
            ->assertStatus(400)
            ->assertJsonPath('error.message', 'limits must be at most 32 bytes as JSON');
        $this->send('POST', 'layouts', '{"title":"U","panels":[{"caps":'.$over.'}]}')
            ->assertStatus(400)
            ->assertJsonPath('error.message', 'panels[0].caps must be at most 32 bytes as JSON');
        $this->assertSame(0, DB::table('layouts')->count());

        $fits = '{"0":"aaaaaaaaaaaa","1":"bbbb"}';
        $made = $this->send('POST', 'layouts', '{"title":"T","limits":'.$fits.'}')->assertCreated();
        $this->assertJsonAt($fits, $made, ['data', 'limits'], 'created');
        $id = self::at($made, ['data', 'documentId']);
        $this->assertJsonAt($fits, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', 'limits'], 'read');
    }

    /**
     * A number past a double (1e400) is stored as Strapi stores it: JavaScript reads it as Infinity,
     * which its JSON writes as null, so the entry is made (never a 500) holding null there, and
     * maxBytes counts it as null.
     */
    public function test_a_json_value_holding_a_number_past_a_double_is_stored_as_null_as_strapi_stores_it(): void
    {
        foreach (['limits' => ['[1e400]', '[null]'], 'value' => ['{"a":-1e400}', '{"a":null}']] as $field => [$json, $stored]) {
            $made = $this->send('POST', 'layouts', '{"title":"U","'.$field.'":'.$json.'}')->assertCreated();
            $this->assertJsonAt($stored, $made, ['data', $field], "{$field}, created");
            $id = self::at($made, ['data', 'documentId']);
            $this->assertJsonAt($stored, $this->send('GET', "layouts/{$id}")->assertOk(), ['data', $field], "{$field}, read");
        }
        $made = $this->send('POST', 'layouts', '{"title":"U","value":1e400,"frame":{"settings":[1,1e400]}}')->assertCreated();
        $id = self::at($made, ['data', 'documentId']);
        $read = $this->send('GET', "layouts/{$id}?".self::DEEP)->assertOk();
        $this->assertNull(self::at($read, ['data', 'value']));
        $this->assertJsonAt('[1,null]', $read, ['data', 'frame', 'settings'], 'frame.settings, read');

        // Six nulls are 31 bytes, within limits' 32; seven are 36.
        $this->send('POST', 'layouts', '{"title":"U","limits":['.implode(',', array_fill(0, 6, '1e400')).']}')->assertCreated();
        $this->send('POST', 'layouts', '{"title":"U","limits":['.implode(',', array_fill(0, 7, '1e400')).']}')
            ->assertStatus(400)
            ->assertJsonPath('error.message', 'limits must be at most 32 bytes as JSON');
    }

    /**
     * The admin's json editor stores a number past a double as the API does: null there, the entry
     * saved (its encoding of PHP's INF threw, a 500).
     */
    public function test_the_admin_json_editor_stores_a_number_past_a_double_as_null(): void
    {
        $admin = AdminUser::query()->forceCreate(['firstname' => 'A', 'email' => 'a@example.test', 'is_active' => true]);
        $admin->givePermissionTo(['layout.create', 'layout.read', 'layout.update']);
        $this->actingAs($admin, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
        foreach (['value' => ['[1e400]', '[null]'], 'limits' => ['{"a":{"b":-1e400}}', '{"a":{"b":null}}']] as $field => [$text, $stored]) {
            Livewire::test(CreateLayout::class)
                ->fillForm(['title' => "admin {$field}", $field => $text])
                ->call('create')
                ->assertHasNoFormErrors();
            $raw = DB::table((new Layout())->getTable())->where('title', "admin {$field}")->value($field);
            $this->assertIsString($raw, $field);
            $this->assertEquals(json_decode($stored), json_decode($raw), $field);
        }
    }

    /**
     * Strapi 5 takes a create's data only as the object of a JSON body: a multipart body's `data`
     * (JSON text, or bracketed fields) is no object, refused with 400 before anything is counted.
     */
    public function test_a_multipart_body_is_refused_as_strapi_refuses_it(): void
    {
        $object = '{"0":"aaaaaaaaaaaa","1":"bbbb"}';
        foreach ([['data' => '{"title":"M","limits":'.$object.'}'], ['data[title]' => 'M', 'data[limits]' => $object]] as $fields) {
            $body = '';
            foreach ($fields as $name => $value) {
                $body .= "--XB\r\nContent-Disposition: form-data; name=\"{$name}\"\r\n\r\n{$value}\r\n";
            }
            $this->app['auth']->forgetGuards();
            $this->call('POST', '/api/layouts', [], [], [], [
                'HTTP_AUTHORIZATION' => 'Bearer '.$this->jwt,
                'HTTP_ACCEPT' => 'application/json',
                'CONTENT_TYPE' => 'multipart/form-data; boundary=XB',
            ], $body.'--XB--'."\r\n")
                ->assertStatus(400)
                ->assertJsonPath('error.message', 'Missing "data" payload in the request body');
        }
        $this->assertSame(0, DB::table('layouts')->count());
    }
}
