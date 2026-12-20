<?php

namespace App\Features\Payment\Controllers;

use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Resources\PaymentMethodResource;
use App\Features\Payment\Requests\StorePaymentMethodRequest;
use App\Features\Payment\Requests\UpdatePaymentMethodRequest;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\DB;

class PaymentMethodController
{
    public function index(Request $request)
    {
        $methods = PaymentMethod::forUser($request->user()->id)
            ->orderByDesc('is_default')
            ->orderByDesc('created_at')
            // Stable tie-break for same-second rows (flaky ordering).
            ->orderByDesc('id')
            ->get();

        return response()->json([
            'data' => PaymentMethodResource::collection($methods),
        ]);
    }

    public function store(StorePaymentMethodRequest $request)
    {
        $data = $request->validated();

        return DB::transaction(function () use ($request, $data) {
            $user = $request->user();

            // Re-adding a previously deleted token restores it instead
            // of colliding with the (now partial) unique index.
            $trashed = PaymentMethod::onlyTrashed()
                ->forUser($user->id)
                ->where('gateway', $data['gateway'])
                ->where('gateway_payment_method_id', $data['gateway_payment_method_id'])
                ->first();

            if ($trashed) {
                $trashed->restore();
                $trashed->fill($data)->save();
                $method = $trashed;
            } else {
                // Idempotent re-add (double submit / retry): the partial
                // unique index would otherwise turn this into a 500.
                $existing = PaymentMethod::forUser($user->id)
                    ->where('gateway', $data['gateway'])
                    ->where('gateway_payment_method_id', $data['gateway_payment_method_id'])
                    ->first();
                if ($existing) {
                    $existing->fill($data)->save();
                    $method = $existing;
                } else {
                    // Client-supplied identifiers are never chargeable:
                    // reusable tokens come only from server-side capture
                    // of a verified gateway payment.
                    $method = $user->paymentMethods()->create(
                        array_merge($data, ['reusable' => false])
                    );
                }
            }

            if (! empty($data['is_default'])) {
                $method->setDefault();
            }

            return (new PaymentMethodResource($method->fresh()))
                ->response()
                ->setStatusCode(201);
        });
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

        return DB::transaction(function () use ($method, $data) {
            $makeDefault = ! empty($data['is_default']);
            unset($data['is_default']);
            $method->update($data);
            if ($makeDefault) {
                $method->setDefault();
            }

            return response()->json(new PaymentMethodResource($method->fresh()));
        });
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
