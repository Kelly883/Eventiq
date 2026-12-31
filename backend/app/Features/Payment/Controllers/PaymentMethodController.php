<?php

namespace App\Features\Payment\Controllers;

use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Resources\PaymentMethodResource;
use App\Features\Payment\Requests\StorePaymentMethodRequest;
use App\Features\Payment\Requests\UpdatePaymentMethodRequest;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Database\QueryException;

class PaymentMethodController
{
    public function index(Request $request)
    {
        $methods = PaymentMethod::forUser($request->user()->id)
            ->orderByDesc('is_default')
            ->orderByDesc('created_at')
            // Stable tie-break for same-second rows (flaky ordering).
            ->orderByDesc('id')
            // Bounded list (audit #54/#55): cap matches the
            // per-user creation cap; legacy over-cap accounts get
            // their newest/default methods, never an unbounded set.
            ->limit(PaymentMethod::MAX_PER_USER)
            ->get();

        return response()->json([
            'data' => PaymentMethodResource::collection($methods),
        ]);
    }

    public function store(StorePaymentMethodRequest $request)
    {
        $data = $request->validated();
        $user = $request->user();

        // Autocommit sequence, no DB::transaction (aborts SQLSTATE
        // 25P02 on the Neon pooler). Every branch is idempotent:
        // re-adding the same token restores/fills the same row, so
        // a retry after a mid-sequence failure converges instead
        // of 500ing on the partial unique index.
        \App\Support\AbortedConnectionGuard::clear('payment_method.store', (string) $user->id);

        // is_default is claimed by setDefault() AFTER clearing
        // siblings; filling it here first would collide with the
        // partial one-default unique index (500 on re-add-as-default).
        $fillData = $data;
        unset($fillData['is_default']);

        $method = $this->findByToken($user->id, $data, withTrashed: true);

        // Audit #54/#55: the per-user cap is enforced atomically
        // by createWithinCap()/restoreWithinCap() (single
        // conditional statements); a count-then-insert check here
        // raced. Idempotent re-add of an already-active method is
        // always allowed; a new/restored row beyond the cap is 422.
        if ($method && $method->trashed()) {
            // Re-adding a previously deleted token restores it
            // instead of colliding with the partial unique index.
            // A trashed former default must not collide with the
            // current default on restore (partial unique index).
            if ($method->is_default && PaymentMethod::forUser($user->id)
                ->where('gateway', $data['gateway'])->where('is_default', true)
                ->whereKeyNot($method->id)->exists()) {
                PaymentMethod::withTrashed()->whereKey($method->id)
                    ->update(['is_default' => false]);
                $method->is_default = false;
            }
            if (! $method->restoreWithinCap()) {
                return $this->capReachedResponse();
            }
            $method->fill($fillData)->save();
        } elseif ($method) {
            // Idempotent re-add (double submit / retry).
            $method->fill($fillData)->save();
        } else {
            try {
                // Client-supplied identifiers are never chargeable:
                // reusable tokens come only from server-side capture
                // of a verified gateway payment.
                $method = PaymentMethod::createWithinCap(array_merge(
                    $fillData,
                    ['user_id' => $user->id, 'reusable' => false]
                ));
            } catch (QueryException $e) {
                // Concurrent identical add won the partial-unique
                // race; fill and return the winner's row.
                $winner = $this->findByToken($user->id, $data, withTrashed: true);
                if (! $winner) {
                    throw $e;
                }
                // A trashed winner goes through the same atomic
                // cap as any restore — never restored unchecked.
                if ($winner->trashed() && ! $winner->restoreWithinCap()) {
                    return $this->capReachedResponse();
                }
                $winner->fill($fillData)->save();
                $method = $winner;
            }
            if ($method === null) {
                // Cap reached — unless a concurrent identical add
                // is the row that filled it, which is an idempotent
                // re-add of this very token.
                $winner = $this->findByToken($user->id, $data);
                if (! $winner) {
                    return $this->capReachedResponse();
                }
                $winner->fill($fillData)->save();
                $method = $winner;
            }
        }

        if (! empty($data['is_default'])) {
            $method->setDefault();
        }

        return (new PaymentMethodResource($method->fresh()))
            ->response()
            ->setStatusCode(201);
    }

    private function capReachedResponse()
    {
        return response()->json([
            'message' => 'You have reached the maximum of '.PaymentMethod::MAX_PER_USER.' saved payment methods. Delete one before adding another.',
            'errors' => ['gateway_payment_method_id' => ['Saved payment method limit reached.']],
        ], 422);
    }

    private function findByToken($userId, array $data, bool $withTrashed = false): ?PaymentMethod
    {
        return PaymentMethod::query()
            ->when($withTrashed, fn ($q) => $q->withTrashed())
            ->forUser($userId)
            ->where('gateway', $data['gateway'])
            ->where('gateway_payment_method_id', $data['gateway_payment_method_id'])
            ->first();
    }

    /** Non-UUID ids are 404, never a Postgres uuid type error (500). */
    private function guardUuid(string $id): void
    {
        abort_unless(Str::isUuid($id), 404);
    }

    public function show(Request $request, string $id)
    {
        $this->guardUuid($id);
        $method = PaymentMethod::forUser($request->user()->id)
            ->where('id', $id)
            ->firstOrFail();

        return response()->json(new PaymentMethodResource($method));
    }

    public function update(UpdatePaymentMethodRequest $request, string $id)
    {
        $this->guardUuid($id);
        $method = PaymentMethod::forUser($request->user()->id)
            ->where('id', $id)
            ->firstOrFail();

        $data = $request->validated();

        // Autocommit: field update, then the idempotent default
        // switch. No DB::transaction (25P02 on the Neon pooler);
        // a retry of the same PUT converges.
        \App\Support\AbortedConnectionGuard::clear('payment_method.update', (string) $request->user()->id);
        $makeDefault = ! empty($data['is_default']);
        unset($data['is_default']);
        $method->update($data);
        if ($makeDefault) {
            $method->setDefault();
        }

        return response()->json(new PaymentMethodResource($method->fresh()));
    }

    public function destroy(Request $request, string $id)
    {
        $this->guardUuid($id);
        $method = PaymentMethod::forUser($request->user()->id)
            ->where('id', $id)
            ->firstOrFail();

        $method->delete();

        return response()->noContent();
    }

    public function setDefault(Request $request, string $id)
    {
        $this->guardUuid($id);
        $method = PaymentMethod::forUser($request->user()->id)
            ->where('id', $id)
            ->whereNull('deleted_at')
            ->firstOrFail();

        $method->setDefault();

        return response()->json(new PaymentMethodResource($method->fresh()));
    }
}
