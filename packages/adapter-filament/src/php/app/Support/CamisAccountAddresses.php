<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The addresses an account may be given (issue #159): those every mailer sends as they stand and
 * every database compares alike, so the check for an address in use is of the address mailed. That
 * is printable ASCII, a dot-atom local part and a domain name: no quoted local part, address
 * literal or comment, and no letter outside ASCII, which a mailer or a collation may read as
 * another (an international domain is written in its xn-- form). An account that already has
 * another address keeps it.
 */
final class CamisAccountAddresses
{
    public const MESSAGE = 'email must be a valid email';

    private const MAX_LENGTH = 254;

    private const MAX_LOCAL_PART_LENGTH = 64;

    /** RFC 5322's atext. */
    private const ATOM = '[a-z0-9!#$%&\'*+\/=?^_`{|}~-]+';

    private const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';

    /** The address as stored, in lower case, or null for a value that is not one to give an account. */
    public static function stored(mixed $value): ?string
    {
        // ASCII before lowercasing, which maps some letters outside it (a Kelvin sign) into it.
        if (! is_string($value) || strlen($value) > self::MAX_LENGTH || ! self::ascii($value)) {
            return null;
        }
        $address = strtolower($value);
        $atom = self::ATOM;
        $label = self::LABEL;
        $plain = strpos($address, '@') <= self::MAX_LOCAL_PART_LENGTH
            // The last label is no number, as in an IPv4 address.
            && preg_match("/\\A{$atom}(?:\\.{$atom})*@(?:{$label}\\.)+(?!\\d+\\z){$label}\\z/", $address) === 1;

        return $plain ? $address : null;
    }

    /** Whether an account whose address is $kept (null for a new one) may be given $value. */
    public static function accepts(mixed $value, ?string $kept = null): bool
    {
        return self::stored($value) !== null
            || ($kept !== null && is_string($value) && ($value === $kept || (self::ascii($value) && strtolower($value) === strtolower($kept))));
    }

    /**
     * Whether an address a sign-in provider vouches for is $kept, an account's that is no address
     * to give one now: the same characters but for case, and not one that lowercases into ASCII.
     */
    public static function same(string $address, ?string $kept): bool
    {
        $folded = mb_strtolower($address);

        return $kept !== null && $folded === mb_strtolower($kept) && (self::ascii($address) || ! self::ascii($folded));
    }

    private static function ascii(string $value): bool
    {
        return mb_check_encoding($value, 'ASCII');
    }
}
