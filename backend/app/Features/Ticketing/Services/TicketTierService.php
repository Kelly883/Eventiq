<?php

namespace App\Features\Ticketing\Services;

use App\Models\TicketTier;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class TicketTierService
{
    /**
     * Sync ticket tiers autocommit (Neon pooler aborts multi-statement transactions, 25P02). Snapshot-compensated on failure.
     * - Update existing tiers (with id)
     * - Create new tiers (without id)
     * - Delete tiers not in request (soft delete)
     *
     * @param int|string $eventId
     * @param array $tiers
     * @return \Illuminate\Database\Eloquent\Collection
     */
    /**
     * Guard: prevent deleting all tiers via empty array when tiers exist.
     * Returns void or throws ValidationException.
     */
    private function assertCanDeleteAllTiers($eventId, array $tiers, string $errorKey = 'ticketTiers'): void
    {
        if (config('ticketing.allow_empty_ticket_tiers', false)) {
            return;
        }

        $hasActive = TicketTier::withTrashed()->where('event_id', $eventId)->get()->filter(fn($t) => !$t->trashed())->isNotEmpty();
        if (empty($tiers) && $hasActive) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                $errorKey => ['Cannot delete all ticket tiers. At least one tier must remain.']
            ]);
        }
    }

    public function syncTiers($eventId, array $tiers, ?\App\Models\User $user = null, ?\Illuminate\Http\Request $request = null, bool $confirmDeleteSoldTiers = false)
    {
        // Autocommit: no explicit transaction / row lock (pooler
        // 25P02 poison, publish/checkout saga). Snapshot first;
        // any failure compensates back to it.
        $snapshot = TicketTier::withTrashed()->where('event_id', $eventId)->get()
            ->mapWithKeys(fn ($t) => [$t->id => $t->getAttributes()])->all();
        $createdIds = [];
        // Audit #101: compensation may only undo fields THIS sync
        // wrote, and only while they still hold the value this sync
        // set. sold_count is checkout-owned and never restored.
        $syncWrites = [];
        try {
            $this->assertCanDeleteAllTiers($eventId, $tiers, 'ticketTiers');
            $existing = TicketTier::withTrashed()->where('event_id', $eventId)->get()->keyBy('id');
            $keepIds = [];

            // A tier sent without an id but with the name of an existing
            // tier is that tier (clients resend the full set; only some
            // entries carry ids). Creating a second active row with the
            // same name violates the partial unique index on Postgres
            // (SQLite's NULL-distinct unique hid it) and would orphan
            // the original tier's sales/inventory.
            $tiers = array_map(fn ($t) => $this->normalizeTierData($t), $tiers);
            $claimedIds = collect($tiers)->pluck('id')->filter()->map(fn ($id) => (int) $id)->all();
            foreach ($tiers as $i => $tierData) {
                if (! empty($tierData['id']) || empty($tierData['name'])) {
                    continue;
                }
                $match = $existing
                    ->reject(fn ($t) => in_array((int) $t->id, $claimedIds, true))
                    ->filter(fn ($t) => $t->name === $tierData['name'])
                    ->sortBy(fn ($t) => $t->trashed() ? 1 : 0)
                    ->first();
                if ($match) {
                    $tiers[$i]['id'] = $match->id;
                    $claimedIds[] = (int) $match->id;
                }
            }

            // Soft-delete omitted tiers BEFORE updates/creates so a
            // rename or reactivation cannot collide with a tier that is
            // leaving the set (unique active name per event).
            $toDeleteIds = $existing->keys()->diff($claimedIds);
            if (! $confirmDeleteSoldTiers) {
                $soldNames = $toDeleteIds
                    ->map(fn ($id) => $existing->get($id))
                    ->filter(fn ($t) => $t && ! $t->trashed() && ($t->sold_count ?? 0) > 0)
                    ->map(fn ($t) => "'{$t->name}' ({$t->sold_count} sold)")
                    ->values();
                if ($soldNames->isNotEmpty()) {
                    throw \Illuminate\Validation\ValidationException::withMessages([
                        'ticketTiers' => ['Deleting tier(s) with sales requires confirmation: ' . $soldNames->implode(', ') . '. Resend with confirm_delete_sold_tiers=true.'],
                    ]);
                }
            }
            foreach ($toDeleteIds as $deleteId) {
                $tier = $existing->get($deleteId);
                if ($tier && ! $tier->trashed()) {
                    if ($user) {
                        $this->logTierAudit('ticket_tier.deleted', $user, $eventId, $tier, $tier->toArray(), null, $request);
                    }
                    $tier->delete();
                    $syncWrites[$tier->id]['deleted_at'] = $tier->deleted_at?->toDateTimeString();
                }
            }

            foreach ($tiers as $index => $tierData) {
                // Normalize camelCase to snake_case for compat
                $tierData = $this->normalizeTierData($tierData);

                $tierId = $tierData['id'] ?? null;

                if ($tierId && $existing->has($tierId)) {
                    $tier = $existing->get($tierId);
                    // Ensure tier belongs to this event (defense, though policy already checked)
                    if ((int) $tier->event_id !== (int) $eventId) {
                        throw new \Illuminate\Validation\ValidationException(
                            validator([], []),
                            response()->json(['message' => 'Ticket tier does not belong to this event'], 422)
                        );
                    }

                    if (isset($tierData['quantity']) && $tierData['quantity'] !== null
                        && (int) $tierData['quantity'] < ($tier->sold_count ?? 0)) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.quantity" => ["Quantity cannot be less than {$tier->sold_count} already sold for '{$tier->name}'."],
                        ]);
                    }
                    $oldValues = $tier->toArray();
                    $payload = $this->mapTierDataForUpdate($tierData, $eventId, $index, $tier);
                    // Cross-field invariants on the MERGED tier: a
                    // partial PATCH (e.g. early_bird_price alone)
                    // must not invert against stored values the
                    // request never sent. Request validation only
                    // sees fields present in the payload.
                    $merged = array_merge($tier->only([
                        'price', 'early_bird_price', 'early_bird_end_date',
                        'sales_start_date', 'sales_end_date',
                        'min_purchase', 'max_purchase',
                    ]), array_intersect_key($payload, array_flip([
                        'price', 'early_bird_price', 'early_bird_end_date',
                        'sales_start_date', 'sales_end_date',
                        'min_purchase', 'max_purchase',
                    ])));
                    if ($merged['early_bird_price'] !== null && $merged['price'] !== null
                        && (float) $merged['early_bird_price'] >= (float) $merged['price']) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.early_bird_price" => ['Early bird price must be less than regular price.'],
                        ]);
                    }
                    if ($merged['early_bird_price'] !== null && empty($merged['early_bird_end_date'])) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.early_bird_end_date" => ['The early bird end date field is required when early bird price is present.'],
                        ]);
                    }
                    if (! empty($merged['sales_start_date']) && ! empty($merged['sales_end_date'])
                        && \Carbon\Carbon::parse($merged['sales_end_date'])->lte(\Carbon\Carbon::parse($merged['sales_start_date']))) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.sales_end_date" => ['Sales end date must be after sales start date.'],
                        ]);
                    }
                    if (! empty($merged['early_bird_end_date']) && ! empty($merged['sales_end_date'])
                        && \Carbon\Carbon::parse($merged['early_bird_end_date'])->gte(\Carbon\Carbon::parse($merged['sales_end_date']))) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.early_bird_end_date" => ['Early bird end date must be before sales end date.'],
                        ]);
                    }
                    if ($merged['min_purchase'] !== null && $merged['max_purchase'] !== null
                        && (int) $merged['max_purchase'] < (int) $merged['min_purchase']) {
                        throw \Illuminate\Validation\ValidationException::withMessages([
                            "ticketTiers.{$index}.max_purchase" => ['Max purchase must be at least min purchase.'],
                        ]);
                    }
                    if ($tier->trashed()) {
                        // Reactivate and rename in one UPDATE: restoring
                        // first under the old name can collide with an
                        // active tier that took that name meanwhile.
                        $payload['deleted_at'] = null;
                    }
                    $tier->forceFill($payload)->save();
                    foreach ($payload as $field => $value) {
                        $syncWrites[$tier->id][$field] = $tier->getAttributes()[$field] ?? $value;
                    }
                    $keepIds[] = $tierId;

                    // Per-tier audit log
                    if ($user) {
                        $this->logTierAudit('ticket_tier.updated', $user, $eventId, $tier, $oldValues, $tier->toArray(), $request);
                    }
                } else {
                    // Create new tier
                    $payload = $this->mapTierData($tierData, $eventId, $index);
                    // Remove id if present for new
                    unset($payload['id']);
                    $newTier = TicketTier::create($payload);
                    $createdIds[] = $newTier->id;
                    $keepIds[] = $newTier->id;

                    // Per-tier audit log
                    if ($user) {
                        $this->logTierAudit('ticket_tier.created', $user, $eventId, $newTier, null, $newTier->toArray(), $request);
                    }
                }
            }

            return TicketTier::where('event_id', $eventId)->orderBy('id')->get();
        } catch (\Throwable $e) {
            // Compensate in reverse: drop created, restore snapshot.
            try {
                \App\Support\AbortedConnectionGuard::clear('ticket_tier_sync.compensate');
                foreach ($createdIds as $cid) {
                    // Never force-delete a tier a concurrent checkout
                    // already sold from; leaving it is recoverable,
                    // deleting sold inventory is not.
                    TicketTier::withTrashed()->where('id', $cid)
                        ->where(function ($q) {
                            $q->whereNull('sold_count')->orWhere('sold_count', 0);
                        })->forceDelete();
                }
                foreach ($syncWrites as $id => $fields) {
                    if (! isset($snapshot[$id])) {
                        continue;
                    }
                    // Audit #101 residual: compensation previously
                    // read the row, compared fields in PHP, then
                    // saveQuietly() wrote them back — a concurrent
                    // edit landing between the read and the write
                    // was still overwritten. Restore is now a
                    // conditional UPDATE: a field is only put back
                    // while it still holds the exact value this
                    // sync set, checked by the database in the
                    // same statement. sold_count is checkout-owned
                    // and never restored; quantity is only restored
                    // while it still covers the current sold_count.
                    $restore = [];
                    $conditions = [];
                    foreach ($fields as $field => $setValue) {
                        if (in_array($field, ['sold_count', 'updated_at'], true)) {
                            continue;
                        }
                        $conditions[$field] = $setValue;
                        $restore[$field] = $snapshot[$id][$field] ?? null;
                    }
                    if ($restore === []) {
                        continue;
                    }

                    try {
                        if ($this->conditionalTierRestore($id, $conditions, $restore) === 1) {
                            continue;
                        }
                        // Some field moved concurrently: restore
                        // the still-unchanged fields one by one,
                        // each under its own conditional write.
                        foreach ($conditions as $field => $setValue) {
                            $this->conditionalTierRestore(
                                $id,
                                [$field => $setValue],
                                [$field => $restore[$field]]
                            );
                        }
                    } catch (\Throwable $tierError) {
                        // e.g. restoring a name/deleted_at now
                        // collides with the active-name unique
                        // index: log and keep compensating the
                        // remaining tiers instead of aborting.
                        Log::error('ticket_tier_sync.compensation_tier_failed', [
                            'event_id' => $eventId,
                            'tier_id' => $id,
                            'error' => $tierError->getMessage(),
                        ]);
                    }
                }
            } catch (\Throwable $ce) {
                Log::error('ticket_tier_sync.compensation_failed', ['event_id' => $eventId, 'error' => $ce->getMessage()]);
            }
            throw $e;
        }
    }

    /**
     * One conditional compensation write (#101): set $restore
     * only while every field in $conditions still holds the
     * value this sync set. Returns affected rows.
     */
    private function conditionalTierRestore($id, array $conditions, array $restore): int
    {
        $query = DB::table('ticket_tiers')->where('id', $id);
        foreach ($conditions as $field => $setValue) {
            if ($setValue === null) {
                $query->whereNull($field);
            } else {
                $query->where($field, $setValue);
            }
        }
        if (array_key_exists('quantity', $restore) && $restore['quantity'] !== null) {
            // Never restore a quantity below what checkout has
            // since sold into the sync's raised quantity.
            $query->whereRaw('? >= COALESCE(sold_count, 0)', [(int) $restore['quantity']]);
        }

        return $query->update($restore + ['updated_at' => now()]);
    }

    private function logTierAudit(string $action, \App\Models\User $user, $eventId, TicketTier $tier, ?array $oldValues, ?array $newValues, ?\Illuminate\Http\Request $request): void
    {
        try {
            \App\Services\Audit\AuditLogger::log(
                action: $action,
                user: $user,
                resourceType: 'ticket',
                resourceId: (string) $tier->id,
                description: str_replace(['ticket_tier.', 'ticket_tier_'], ['Tier ', 'Tier '], $action) . " '{$tier->name}' for event #{$eventId}",
                oldValues: $oldValues,
                newValues: $newValues,
                request: $request,
            );
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Failed to write tier audit log', ['error' => $e->getMessage()]);
        }
    }

    private function normalizeTierData(array $data): array
    {
        // Handle camelCase
        if (isset($data['salesStartDate']) && !isset($data['sales_start_date'])) {
            $data['sales_start_date'] = $data['salesStartDate'];
        }
        if (isset($data['salesEndDate']) && !isset($data['sales_end_date'])) {
            $data['sales_end_date'] = $data['salesEndDate'];
        }
        if (isset($data['earlyBirdPrice']) && !isset($data['early_bird_price'])) {
            $data['early_bird_price'] = $data['earlyBirdPrice'];
        }
        if (isset($data['earlyBirdEndDate']) && !isset($data['early_bird_end_date'])) {
            $data['early_bird_end_date'] = $data['earlyBirdEndDate'];
        }
        if (isset($data['maxPerCustomer']) && !isset($data['max_per_customer'])) {
            $data['max_per_customer'] = $data['maxPerCustomer'];
        }
        if (isset($data['tierImageUrl']) && !isset($data['tier_image_url'])) {
            $data['tier_image_url'] = $data['tierImageUrl'];
        }
        if (isset($data['benefitsDescription']) && !isset($data['benefits_description'])) {
            $data['benefits_description'] = $data['benefitsDescription'];
        }
        if (isset($data['minPurchase']) && !isset($data['min_purchase'])) {
            $data['min_purchase'] = $data['minPurchase'];
        }
        if (isset($data['maxPurchase']) && !isset($data['max_purchase'])) {
            $data['max_purchase'] = $data['maxPurchase'];
        }
        if (isset($data['tierOrder']) && !isset($data['tier_order'])) {
            $data['tier_order'] = $data['tierOrder'];
        }
        return $data;
    }

    private function mapTierData(array $tierData, $eventId, int $index = 0): array
    {
        return [
            'event_id' => $eventId,
            'name' => $tierData['name'] ?? null,
            'price' => isset($tierData['price']) ? (float) $tierData['price'] : 0,
            'quantity' => isset($tierData['quantity']) ? (int) $tierData['quantity'] : null,
            'sales_start_date' => $tierData['sales_start_date'] ?? null,
            'sales_end_date' => $tierData['sales_end_date'] ?? null,
            'benefits_description' => $tierData['benefits_description'] ?? $tierData['description'] ?? null,
            'min_purchase' => isset($tierData['min_purchase']) && $tierData['min_purchase'] !== null ? (int) $tierData['min_purchase'] : 1,
            'max_purchase' => isset($tierData['max_purchase']) && $tierData['max_purchase'] !== null ? (int) $tierData['max_purchase'] : null,
            'tier_image_url' => $tierData['tier_image_url'] ?? null,
            'early_bird_price' => isset($tierData['early_bird_price']) ? (float) $tierData['early_bird_price'] : null,
            'early_bird_end_date' => $tierData['early_bird_end_date'] ?? null,
            'max_per_customer' => isset($tierData['max_per_customer']) ? (int) $tierData['max_per_customer'] : null,
            'tier_order' => $tierData['tier_order'] ?? $index,
            'is_active' => $tierData['is_active'] ?? true,
            'currency' => $tierData['currency'] ?? 'NGN',
            'status' => $tierData['status'] ?? 'published',
            // Support extra fields from base model
            'description' => $tierData['description'] ?? $tierData['benefits_description'] ?? null,
            'benefits' => $tierData['benefits'] ?? null,
        ];
    }

    private function mapTierDataForUpdate(array $tierData, $eventId, int $index, $existingTier): array
    {
        $payload = [];
        if (array_key_exists('name', $tierData)) $payload['name'] = $tierData['name'];
        if (array_key_exists('price', $tierData)) $payload['price'] = (float) $tierData['price'];
        if (array_key_exists('quantity', $tierData) && $tierData['quantity'] !== null) $payload['quantity'] = (int) $tierData['quantity'];
        if (array_key_exists('sales_start_date', $tierData)) $payload['sales_start_date'] = $tierData['sales_start_date'];
        if (array_key_exists('sales_end_date', $tierData)) $payload['sales_end_date'] = $tierData['sales_end_date'];
        if (array_key_exists('benefits_description', $tierData)) {
            $payload['benefits_description'] = $tierData['benefits_description'];
            $payload['description'] = $tierData['benefits_description'];
        } elseif (array_key_exists('description', $tierData)) {
            // description and benefits_description are the same organizer-facing
            // text in two columns; keep them in sync so neither read path reverts.
            $payload['description'] = $tierData['description'];
            $payload['benefits_description'] = $tierData['description'];
        }
        if (array_key_exists('min_purchase', $tierData)) $payload['min_purchase'] = $tierData['min_purchase'] !== null ? (int) $tierData['min_purchase'] : 1;
        if (array_key_exists('max_purchase', $tierData)) $payload['max_purchase'] = $tierData['max_purchase'] !== null ? (int) $tierData['max_purchase'] : null;
        if (array_key_exists('tier_image_url', $tierData)) $payload['tier_image_url'] = $tierData['tier_image_url'];
        if (array_key_exists('early_bird_price', $tierData)) $payload['early_bird_price'] = $tierData['early_bird_price'] !== null ? (float) $tierData['early_bird_price'] : null;
        if (array_key_exists('early_bird_end_date', $tierData)) $payload['early_bird_end_date'] = $tierData['early_bird_end_date'];
        if (array_key_exists('max_per_customer', $tierData)) $payload['max_per_customer'] = $tierData['max_per_customer'] !== null ? (int) $tierData['max_per_customer'] : null;
        if (array_key_exists('currency', $tierData)) $payload['currency'] = $tierData['currency'];
        if (array_key_exists('status', $tierData)) $payload['status'] = $tierData['status'];
        if (array_key_exists('is_active', $tierData)) $payload['is_active'] = $tierData['is_active'];
        if (array_key_exists('benefits', $tierData)) $payload['benefits'] = $tierData['benefits'];
        if (array_key_exists('tier_order', $tierData)) {
            $payload['tier_order'] = $tierData['tier_order'];
        } else {
            $payload['tier_order'] = $index;
        }
        return $payload;
    }

}
