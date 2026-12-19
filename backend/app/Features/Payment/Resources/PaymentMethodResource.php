<?php

namespace App\Features\Payment\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class PaymentMethodResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'gateway' => $this->gateway?->value,
            // gateway_payment_method_id is deliberately NOT exposed:
            // chargeToken() falls back to it as the chargeable token,
            // so it is a secret-equivalent. Charging is unaffected.
            'type' => $this->type?->value,
            'status' => $this->status?->value,
            'reusable' => (bool) $this->reusable,
            'chargeable' => $this->isChargeable(),
            'brand' => $this->brand,
            'lastFour' => $this->last_four,
            'expiryMonth' => $this->exp_month,
            'expiryYear' => $this->exp_year,
            'bankName' => $this->bank_name,
            'accountName' => $this->account_name,
            'accountNumberLast4' => $this->account_number_last4,
            'displayLabel' => $this->displayLabel(),
            'isDefault' => (bool) $this->is_default,
            'isExpired' => $this->isExpired(),
            'lastUsedAt' => $this->last_used_at?->toIso8601String(),
            'createdAt' => $this->created_at?->toIso8601String(),
            'updatedAt' => $this->updated_at?->toIso8601String(),
        ];
    }
}
