import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "../../runtime-php";

/** A sign-up's Cloudflare Turnstile token (TURNSTILE_SECRET_KEY), on both storage layouts. */
export const CAPTCHA_PATH = "app/Support/CamisCaptcha.php";
export const SIGN_UP_CAPTCHA_PATH = "app/Http/Middleware/CamisSignUpCaptcha.php";

export const signUpCaptchaFiles = (): GeneratedFile[] =>
  [CAPTCHA_PATH, SIGN_UP_CAPTCHA_PATH].map((path) => ({
    path,
    content: runtimePhp(new URL(`./php/${path}`, import.meta.url)),
  }));

/** config/camis.php's key: no secret, the default, asks no sign-up for a token. */
export const captchaConfigKeys = (): string => `

    // Cloudflare Turnstile's secret key: with it set, a sign-up must carry the token its widget gave
    // the visitor, in the header X-Captcha-Token (CamisCaptcha). Empty asks for none.
    'captcha' => [
        'turnstile_secret' => trim((string) env('TURNSTILE_SECRET_KEY', '')),
    ],`;
