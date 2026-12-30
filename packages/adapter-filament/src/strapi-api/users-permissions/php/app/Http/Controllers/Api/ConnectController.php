<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\CamisSignUp;
use App\Support\CamisSignUpStop;
use App\Support\StrapiError;
use App\Support\StrapiOAuth;
use App\Support\StrapiProviders;
use App\Support\StrapiRateLimits;
use App\Support\StrapiSessions;
use App\Support\StrapiUsers;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;

/** users-permissions' connect routes and its provider sign-in (auth.connect, auth.callback). */
final class ConnectController extends Controller
{
    public function connect(Request $request, string $provider): RedirectResponse
    {
        $settings = self::enabled($provider);
        $callback = $request->query('callback') ?? (StrapiOAuth::grant($request)['dynamic']['callback'] ?? null);
        if ($callback !== null) {
            if (! StrapiOAuth::validCallback($callback, $settings['callback'] ?? null)) {
                throw StrapiError::validation('Invalid callback URL provided', ['callback' => $callback]);
            }
            // Kept across the provider's redirect, which the request itself does not survive.
            $grant = StrapiOAuth::grant($request) ?? [];
            $grant['dynamic'] = ['callback' => $callback] + (is_array($grant['dynamic'] ?? null) ? $grant['dynamic'] : []);
            StrapiOAuth::setGrant($request, $grant);
            $settings['callback'] = $callback;
        }

        return StrapiOAuth::start($request, self::runnable($provider, $settings));
    }

    public function callback(Request $request, string $provider): RedirectResponse
    {
        $settings = self::enabled($provider);
        $callback = StrapiOAuth::grant($request)['dynamic']['callback'] ?? null;
        if (! in_array($callback, [null, '', false], true)) {
            $settings['callback'] = $callback;
        }
        $runnable = self::runnable($provider, $settings);
        $front = $settings['callback'] ?? null;
        if (! is_string($front) || $front === '') {
            throw StrapiUsers::application('Provider callback URL is not configured');
        }

        return StrapiOAuth::finish($request, $runnable, $front);
    }

    /** Signs in with what the provider's round trip left in the session. */
    public function signIn(Request $request, string $provider): JsonResponse
    {
        if ($provider === 'local') {
            return app(AuthController::class)->login($request);
        }

        return $this->provided($request, $provider, null);
    }

    /**
     * A provider's first sign-in, finished with the sign-up screen's fields (accounts.signUp): the
     * provider's answer is the one the round trip left in the session, as for signIn.
     */
    public function signUp(Request $request, string $provider): JsonResponse
    {
        if (! CamisSignUp::screens() || $provider === 'local') {
            abort(404);
        }

        return $this->provided($request, $provider, $request->json()->all());
    }

    /** @param array<array-key, mixed>|null $body */
    private function provided(Request $request, string $provider, ?array $body): JsonResponse
    {
        StrapiRateLimits::refuse($request, 'provider');
        self::enabled($provider);
        $fields = $body === null ? null : CamisSignUp::fields($body);
        try {
            $grant = StrapiOAuth::grant($request)['response'] ?? null;
            if (! is_array($grant) || $grant === []) {
                throw StrapiUsers::application('OAuth authentication requires a completed provider session');
            }
            $user = StrapiProviders::connect($provider, $grant, $fields);
            if ((bool) $user->blocked) {
                throw new StrapiError(403, 'ForbiddenError', 'Your account has been blocked by an administrator');
            }

            return StrapiSessions::login($request, $user);
        } catch (CamisSignUpStop $stop) {
            if ($stop->refused) {
                // A refused sign-up keeps nothing of the provider's answer either.
                StrapiOAuth::forget($request);
            }

            throw $stop->error;
        } catch (\PDOException $error) {
            // A failed query's message holds its values: reported, and answered as any other.
            throw $error;
        } catch (\Throwable $error) {
            // Strapi answers every failure here as an ApplicationError with its message.
            throw StrapiUsers::application($error->getMessage());
        }
    }

    /** @return array<string, mixed> */
    private static function enabled(string $provider): array
    {
        $settings = StrapiProviders::settings()[$provider] ?? null;
        if (! is_array($settings) || ! (bool) ($settings['enabled'] ?? false)) {
            throw StrapiUsers::application('This provider is disabled');
        }

        return $settings;
    }

    /**
     * @param array<string, mixed> $settings
     * @return array<string, mixed>
     */
    private static function runnable(string $provider, array $settings): array
    {
        return StrapiOAuth::provider($provider, $settings) ?? throw StrapiUsers::application('Unknown OAuth provider');
    }
}
