<?php

declare(strict_types=1);

namespace App\Support;

use Closure;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;

/**
 * A PUT whose key names its entry (a type with upsertBy) looks for the row and creates one when
 * there is none. Two such PUTs of one new key at once would both find none and both create one:
 * Strapi's tables carry no unique index to refuse the second, and a migration's unique index
 * answers it with a 500. One write of a key runs at a time under a cache lock, so the second finds
 * the first's row and updates it. The lock holds across processes only on a store that shares it
 * between them (file on one host, database, redis), not on the array store.
 */
final class StrapiUpserts
{
    /** Seconds a write waits for another write of its key before answering 503. */
    private const WAIT_SECONDS = 10;

    /** Seconds a lock outlives a write that dies holding it, longer than any wait for it. */
    private const LOCK_SECONDS = 30;

    /**
     * @template T
     *
     * @param  Closure(): T  $write
     * @return T
     */
    public static function serialize(string $type, string $key, Closure $write): mixed
    {
        $name = 'camis-upsert:'.hash('sha256', $type."\0".$key);
        try {
            return Cache::lock($name, self::LOCK_SECONDS)->block(self::WAIT_SECONDS, $write);
        } catch (LockTimeoutException) {
            throw new StrapiError(503, 'ServiceUnavailableError', 'Another write of this entry is in progress; try again');
        }
    }
}
