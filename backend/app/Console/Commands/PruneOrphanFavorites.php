<?php

namespace App\Console\Commands;

use App\Models\Favorite;
use Illuminate\Console\Command;

/**
 * Remove favorites whose event no longer exists (hard- or
 * soft-deleted). Unpublished/private events keep their favorites
 * (excluded from listings, restored on republish).
 */
class PruneOrphanFavorites extends Command
{
    protected $signature = 'favorites:prune-orphans';

    protected $description = 'Delete favorites pointing at deleted events';

    public function handle(): int
    {
        $deleted = Favorite::query()
            ->where(function ($q) {
                $q->whereDoesntHave('event')
                    ->orWhereHas('event', fn ($e) => $e->onlyTrashed());
            })
            ->delete();

        $this->info("Pruned {$deleted} orphan favorite(s).");

        return self::SUCCESS;
    }
}
