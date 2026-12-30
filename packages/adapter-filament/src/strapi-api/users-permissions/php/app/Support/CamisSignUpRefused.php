<?php

declare(strict_types=1);

namespace App\Support;

/** Thrown by the sign-up screen to refuse a sign-up; its message is the visitor's. */
final class CamisSignUpRefused extends \RuntimeException {}
