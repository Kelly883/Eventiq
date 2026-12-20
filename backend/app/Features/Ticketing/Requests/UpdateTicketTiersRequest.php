<?php

namespace App\Features\Ticketing\Requests;

use App\Models\Event;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class UpdateTicketTiersRequest extends FormRequest
{
    public function authorize(): bool
    {
        // 401/404/403 precede 422 (ownership before validation, so
        // a non-owner cannot probe tier validation/existence).
        $user = $this->user();
        if (! $user) {
            throw new HttpResponseException(response()->json(['message' => 'Unauthenticated'], 401));
        }
        $eventId = $this->route('event') ?? $this->route('eventId') ?? $this->route('id');
        if ($eventId instanceof Event) {
            $eventId = $eventId->id;
        }
        $event = \App\Support\IdGuard::isBigintId($eventId)
            ? Event::without('analyticsEventsMetric')->find($eventId) : null;
        if (! $event) {
            throw new HttpResponseException(response()->json(['message' => 'Event not found'], 404));
        }
        if (! Gate::forUser($user)->allows('update', $event)) {
            throw new HttpResponseException(response()->json(['message' => 'Forbidden — you are not the event organizer'], 403));
        }

        return true;
    }

    protected function prepareForValidation(): void
    {
        $tiers = $this->input('ticketTiers', $this->input('tiers', null));
        if ($tiers !== null && !$this->has('ticketTiers')) {
            $this->merge(['ticketTiers' => $tiers]);
        }
        $tiers2 = $this->input('ticket_tiers');
        if ($tiers2 !== null && !$this->has('ticketTiers')) {
            $this->merge(['ticketTiers' => $tiers2]);
        }
    }

    public function rules(): array
    {
        $eventId = $this->route('event') ?? $this->route('eventId') ?? $this->input('eventId') ?? $this->input('event_id');
        return [
            'eventId' => ['sometimes', 'integer', 'exists:events,id'],
            'event_id' => ['sometimes', 'integer', 'exists:events,id'],
            'version' => ['sometimes', 'integer'],
            'ticketTiers' => ['present', 'array', 'max:10'],
            'ticketTiers.*.id' => ['nullable', 'integer', Rule::exists('ticket_tiers', 'id')->where(function ($query) use ($eventId) {
                if ($eventId) $query->where('event_id', $eventId);
            })],
            'ticketTiers.*.name' => ['sometimes', 'string', 'min:1', 'max:255'],
            'ticketTiers.*.price' => ['sometimes', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticketTiers.*.quantity' => ['sometimes', 'nullable', 'integer', 'gt:0'],
            'ticketTiers.*.sales_start_date' => ['nullable', 'date'],
            'ticketTiers.*.sales_end_date' => ['nullable', 'date'],
            'ticketTiers.*.benefits_description' => ['nullable', 'string', 'max:2000'],
            'ticketTiers.*.description' => ['nullable', 'string', 'max:2000'],
            'ticketTiers.*.min_purchase' => ['nullable', 'integer', 'min:1'],
            'ticketTiers.*.max_purchase' => ['nullable', 'integer', 'min:1'],
            'confirm_delete_sold_tiers' => ['sometimes', 'boolean'],
            'ticketTiers.*.tier_image_url' => ['nullable', 'string', 'max:2048'],
            'ticketTiers.*.early_bird_price' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticketTiers.*.early_bird_end_date' => ['nullable', 'date'],
            'ticketTiers.*.max_per_customer' => ['nullable', 'integer', 'gt:0'],
            'ticketTiers.*.currency' => ['sometimes', 'string', 'size:3', 'alpha'],
            'ticketTiers.*.status' => ['sometimes', 'string', 'in:published,draft,archived'],
            'ticketTiers.*.is_active' => ['sometimes', 'boolean'],
            'ticketTiers.*.tier_order' => ['sometimes', 'integer', 'min:0'],
            // PRD 280: camelCase aliases the service maps into columns
            // carry the same rules as their snake_case twins — an
            // alias must never bypass validation (or be silently
            // dropped by validated()).
            'ticketTiers.*.salesStartDate' => ['nullable', 'date'],
            'ticketTiers.*.salesEndDate' => ['nullable', 'date'],
            'ticketTiers.*.earlyBirdPrice' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticketTiers.*.earlyBirdEndDate' => ['nullable', 'date'],
            'ticketTiers.*.maxPerCustomer' => ['nullable', 'integer', 'gt:0'],
            'ticketTiers.*.minPurchase' => ['nullable', 'integer', 'min:1'],
            'ticketTiers.*.maxPurchase' => ['nullable', 'integer', 'min:1'],
            'ticketTiers.*.tierImageUrl' => ['nullable', 'string', 'max:2048'],
            'ticketTiers.*.benefitsDescription' => ['nullable', 'string', 'max:2000'],
            'ticketTiers.*.tierOrder' => ['sometimes', 'integer', 'min:0'],
            'tiers' => ['sometimes', 'array'],
            'tiers.*.name' => ['sometimes', 'string'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($v) {
            $tiers = $this->input('ticketTiers', $this->input('tiers', null));
            if (!is_array($tiers)) {
                return;
            }

            $seenIds = [];
            foreach ($tiers as $index => $tier) {
                if (! is_array($tier)) {
                    $v->errors()->add("ticketTiers.{$index}", 'Each ticket tier must be an object.');
                    continue;
                }
                if (! empty($tier['id'])) {
                    if (in_array((int) $tier['id'], $seenIds, true)) {
                        $v->errors()->add("ticketTiers.{$index}.id", 'Duplicate ticket tier in request.');
                    }
                    $seenIds[] = (int) $tier['id'];
                }
            }

            // Application-level duplicate name detection — SQLite considers NULL
            // distinct in unique indexes so a DB constraint alone is unreliable.
            $seenNames = [];
            foreach ($tiers as $index => $tier) {
                if (! is_array($tier)) {
                    continue;
                }
                $name = $tier['name'] ?? null;
                if (is_string($name) && trim($name) !== '') {
                    $normalized = strtolower(trim((string) $name));
                    if (in_array($normalized, $seenNames, true)) {
                        $v->errors()->add("ticketTiers.{$index}.name", 'A tier with this name already exists for this event.');
                    }
                    $seenNames[] = $normalized;
                }
            }

            foreach ($tiers as $index => $tier) {
                if (! is_array($tier)) {
                    continue;
                }
                $id = $tier['id'] ?? null;
                $isNew = empty($id);

                $name = $tier['name'] ?? null;
                $price = $tier['price'] ?? null;
                $quantity = $tier['quantity'] ?? null;
                $earlyBirdPrice = $tier['early_bird_price'] ?? $tier['earlyBirdPrice'] ?? null;
                $salesStart = $tier['sales_start_date'] ?? $tier['salesStartDate'] ?? null;
                $salesEnd = $tier['sales_end_date'] ?? $tier['salesEndDate'] ?? null;
                $earlyBirdEnd = $tier['early_bird_end_date'] ?? $tier['earlyBirdEndDate'] ?? null;

                if ($isNew) {
                    if (! is_string($name) || trim($name) === '') {
                        $v->errors()->add("ticketTiers.{$index}.name", 'The name field is required.');
                    }
                    if ($price === null || $price === '') {
                        $v->errors()->add("ticketTiers.{$index}.price", 'The price field is required.');
                    }
                    if ($quantity === null || $quantity === '') {
                        $v->errors()->add("ticketTiers.{$index}.quantity", 'The quantity field is required.');
                    }
                }

                if (is_string($name) && !$isNew && trim($name) === '') {
                    $v->errors()->add("ticketTiers.{$index}.name", 'The name field cannot be empty.');
                }

                if ($earlyBirdPrice !== null && $price !== null && $price !== '') {
                    if ((float) $earlyBirdPrice >= (float) $price) {
                        $v->errors()->add("ticketTiers.{$index}.early_bird_price", 'Early bird price must be less than the regular price.');
                    }
                }

                if ($earlyBirdPrice !== null && $earlyBirdPrice !== '' && ($earlyBirdEnd === null || $earlyBirdEnd === '')) {
                    $v->errors()->add("ticketTiers.{$index}.early_bird_end_date", 'The early bird end date field is required when early bird price is present.');
                }

                if ($salesStart && $salesEnd) {
                    try {
                        $start = \Carbon\Carbon::parse($salesStart);
                        $end = \Carbon\Carbon::parse($salesEnd);
                        if ($end->lte($start)) {
                            $v->errors()->add("ticketTiers.{$index}.sales_end_date", 'Sales end date must be after sales start date.');
                        }
                    } catch (\Throwable $e) {}
                }

                if ($earlyBirdEnd && $salesEnd) {
                    try {
                        $earlyEnd = \Carbon\Carbon::parse($earlyBirdEnd);
                        $salesEndDate = \Carbon\Carbon::parse($salesEnd);
                        if ($earlyEnd->gte($salesEndDate)) {
                            $v->errors()->add("ticketTiers.{$index}.early_bird_end_date", 'Early bird end date must be before sales end date.');
                        }
                    } catch (\Throwable $e) {}
                }

                // Step 333: camelCase aliases must not bypass the
                // min<=max cross-check (same rule as snake_case).
                $minPurchase = $tier['min_purchase'] ?? $tier['minPurchase'] ?? null;
                $maxPurchase = $tier['max_purchase'] ?? $tier['maxPurchase'] ?? null;
                if ($minPurchase !== null && $maxPurchase !== null && (int) $maxPurchase < (int) $minPurchase) {
                    $v->errors()->add("ticketTiers.{$index}.max_purchase", 'Max purchase must be at least min purchase.');
                }

                $tierImageUrl = $tier['tier_image_url'] ?? $tier['tierImageUrl'] ?? null;
                if ($tierImageUrl) {
                    if (str_starts_with($tierImageUrl, 'data:')) {
                        // PRD 280: only raster image data URLs; text/html
                        // and svg+xml data URLs are stored-XSS carriers.
                        if (! preg_match('#^data:image/(png|jpe?g|webp|gif);base64,#i', $tierImageUrl)) {
                            $v->errors()->add("ticketTiers.{$index}.tier_image_url", 'Tier image URL must be a valid URL.');
                        }
                    } elseif (str_starts_with($tierImageUrl, 'blob:')) {
                        // blob: URLs are session-local and dangle once stored.
                        $v->errors()->add("ticketTiers.{$index}.tier_image_url", 'Tier image URL must be a valid URL.');
                    } elseif (str_contains($tierImageUrl, '@')) {
                        $v->errors()->add("ticketTiers.{$index}.tier_image_url", 'Tier image URL must not contain userinfo.');
                    } elseif (filter_var($tierImageUrl, FILTER_VALIDATE_URL) === false) {
                        $v->errors()->add("ticketTiers.{$index}.tier_image_url", 'Tier image URL must be a valid URL.');
                    } else {
                        $allowedHosts = array_filter(array_map('trim', explode(',', config('ticketing.tier_image_allowed_hosts', ''))));
                        if (empty($allowedHosts)) {
                            $allowedHosts = array_filter([
                                parse_url(config('app.url'), PHP_URL_HOST),
                                parse_url(config('filesystems.disks.s3.url') ?? '', PHP_URL_HOST),
                                parse_url(config('filesystems.disks.s3.endpoint') ?? '', PHP_URL_HOST),
                                parse_url(env('AWS_URL', ''), PHP_URL_HOST),
                                'localhost',
                                '127.0.0.1',
                            ]);
                        }
                        $host = parse_url($tierImageUrl, PHP_URL_HOST);
                        if (!$host || !in_array($host, $allowedHosts, true)) {
                            $v->errors()->add("ticketTiers.{$index}.tier_image_url", 'Tier image URL must be from our storage.');
                        }
                    }
                }
            }
        });
    }

    public function messages(): array
    {
        return [
            'ticketTiers.present' => 'The ticket tiers field is required.',
            'ticketTiers.required' => 'The ticket tiers field is required.',
            'ticketTiers.array' => 'The ticket tiers field is required.',
            'ticketTiers.max' => 'The ticket tiers may not have more than 10 items.',
            'ticketTiers.*.price.gt' => 'Price must be greater than 0.',
            'ticketTiers.*.quantity.gt' => 'Quantity must be greater than 0.',
            'ticketTiers.*.sales_end_date.after' => 'Sales end date must be after sales start date.',
            'ticketTiers.*.early_bird_price.lt' => 'Early bird price must be less than the regular price.',
            'ticketTiers.*.tier_image_url.url' => 'Tier image URL must be a valid URL.',
            'ticketTiers.*.tier_image_url.string' => 'Tier image URL must be a valid URL.',
            'ticketTiers.*.early_bird_end_date.required_with' => 'The early bird end date field is required when early bird price is present.',
        ];
    }

    protected function failedValidation(\Illuminate\Contracts\Validation\Validator $validator)
    {
        parent::failedValidation($validator);
    }
}
