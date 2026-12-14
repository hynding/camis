<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class LedgerEntries extends Model
{
    use \App\Models\Concerns\HasMillisecondTimestamps;

    protected $table = 'ledgers_entries';

    protected $fillable = [
        '_position',
        'memo',
        'amount',
    ];

    protected function casts(): array
    {
        return [
            'amount' => \App\Casts\DecimalDigitsCast::class.':20,6',
        ];
    }

    /** A row made without a place goes after the items already there. */
    protected static function booted(): void
    {
        static::creating(function (self $item): void {
            if ($item->getAttribute('_position') === null) {
                $last = static::query()->where('ledger_id', $item->getAttribute('ledger_id'))->max('_position');
                $item->setAttribute('_position', $last === null ? 0 : (int) $last + 1);
            }
        });
    }
}
