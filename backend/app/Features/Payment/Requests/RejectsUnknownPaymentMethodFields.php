<?php
namespace App\Features\Payment\Requests;
use Illuminate\Validation\Validator;
/**
 * PRD 297: raw card data (card_number, cvv, ...) and smuggled ownership /
 * reusability fields (user_id, reusable, authorization_token, status)
 * must be rejected outright, never silently ignored — silently dropping
 * them would let a client believe a PAN was stored, and risks the values
 * landing in request logs.
 */
trait RejectsUnknownPaymentMethodFields
{
    public function withValidator(Validator $validator): void
    {
        $validator->after(function (Validator $v) {
            $unknown = array_diff(array_keys($this->all()), array_keys($this->rules()));
            if ($unknown !== []) {
                $v->errors()->add('payment_method',
                    'Unknown field(s): ' . implode(', ', $unknown) . '. Raw card data must never be sent to this API.');
            }
        });
    }
    /** A gateway token is opaque; a 13-19 digit number is a raw PAN. */
    protected function notPanRule(): \Closure
    {
        return function (string $attribute, $value, \Closure $fail) {
            if (! is_string($value)) {
                return;
            }
            $digits = preg_replace('/[\s-]/', '', $value);
            if (preg_match('/^\d{13,19}$/', $digits)) {
                $fail('The gateway payment method id must be a gateway token, not a card number.');
            }
        };
    }
}
