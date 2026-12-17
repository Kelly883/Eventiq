<?php

namespace Database\Factories;

use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentMethodStatus;
use App\Features\Payment\Enums\PaymentMethodType;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/** @extends Factory<PaymentMethod> */
class PaymentMethodFactory extends Factory
{
    protected $model = PaymentMethod::class;

    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'gateway' => PaymentGateway::PAYSTACK,
            'type' => PaymentMethodType::CARD,
            'status' => PaymentMethodStatus::ACTIVE,
            'gateway_payment_method_id' => 'sig_' . Str::random(24),
            'authorization_token' => 'AUTH_' . Str::random(24),
            'reusable' => true,
            'brand' => 'visa',
            'last_four' => '4242',
            'exp_month' => 12,
            'exp_year' => (int) now()->addYears(3)->format('Y'),
            'is_default' => false,
        ];
    }

    public function flutterwave(): static
    {
        return $this->state(fn () => [
            'gateway' => PaymentGateway::FLUTTERWAVE,
            'gateway_payment_method_id' => 'flw_' . Str::random(24),
            'authorization_token' => 'flw_tok_' . Str::random(24),
        ]);
    }

    public function default(): static
    {
        return $this->state(fn () => ['is_default' => true]);
    }

    public function expired(): static
    {
        return $this->state(fn () => [
            'exp_month' => 1,
            'exp_year' => (int) now()->subYear()->format('Y'),
        ]);
    }

    public function nonReusable(): static
    {
        return $this->state(fn () => ['reusable' => false]);
    }

    public function revoked(): static
    {
        return $this->state(fn () => ['status' => PaymentMethodStatus::REVOKED]);
    }
}
