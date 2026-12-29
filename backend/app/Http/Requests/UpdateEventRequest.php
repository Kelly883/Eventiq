<?php

namespace App\Http\Requests;

use App\Models\Event;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class UpdateEventRequest extends FormRequest
{
    public function authorize(): bool
    {
        // 401/404/403 precede 422 (ownership before validation).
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
            throw new HttpResponseException(response()->json(['message' => 'Forbidden — you do not own this event'], 403));
        }

        return true;
    }

    protected function prepareForValidation(): void
    {
        $merge = [];
        // Step 193: description is rich text (HTML) from the editor.
        // Sanitize server-side with the allowlist sanitizer so stored
        // HTML can never carry script/handlers even from a raw API
        // client; plain text without markup is left untouched.
        if (is_string($this->input('description')) && str_contains($this->input('description'), '<')) {
            $merge['description'] = \App\Features\EmailNotifications\Services\HtmlSanitizer::clean($this->input('description'));
        }

        if ($this->has('venueName') && !$this->has('venue_name')) {
            $merge['venue_name'] = $this->input('venueName');
        }
        if ($this->has('venueAddress') && !$this->has('venue_address')) {
            $merge['venue_address'] = $this->input('venueAddress');
        }
        // banner_image_url only via upload-banner, ignore direct payload
        // Combine split dates if present
        if (!$this->has('start_datetime') && $this->has('startDate')) {
            $date = $this->input('startDate');
            $time = $this->input('startTime') ?? null;
            if ($date && ! is_string($date)) {
                $merge['start_datetime'] = $date;
            } elseif ($date) {
                if ($time !== null && ! is_string($time)) {
                    $time = null;
                }
                if ($time && preg_match('/^\d{1,2}:\d{2}$/', $time)) {
                    $time .= ':00';
                }
                $merge['start_datetime'] = $time ? trim($date . ' ' . $time) : $date;
            }
        } elseif (!$this->has('start_datetime') && $this->has('start_date')) {
            $merge['start_datetime'] = $this->input('start_date');
        }
        if (!$this->has('end_datetime') && $this->has('endDate')) {
            $date = $this->input('endDate');
            $time = $this->input('endTime') ?? null;
            if ($date && ! is_string($date)) {
                $merge['end_datetime'] = $date;
            } elseif ($date) {
                if ($time !== null && ! is_string($time)) {
                    $time = null;
                }
                if ($time && preg_match('/^\d{1,2}:\d{2}$/', $time)) {
                    $time .= ':00';
                }
                $merge['end_datetime'] = $time ? trim($date . ' ' . $time) : $date;
            }
        } elseif (!$this->has('end_datetime') && $this->has('end_date')) {
            $merge['end_datetime'] = $this->input('end_date');
        }
        if ($this->has('ticketTiers') && !$this->has('ticket_tiers')) {
            $merge['ticket_tiers'] = $this->input('ticketTiers');
        }
        if ($this->has('capacity') && is_string($this->input('capacity')) && preg_match('/^-?\d+$/', trim($this->input('capacity')))) {
            $merge['capacity'] = (int) trim($this->input('capacity'));
        }
        if ($this->has('isPublic') && !$this->has('is_public')) {
            $merge['is_public'] = filter_var($this->input('isPublic'), FILTER_VALIDATE_BOOLEAN);
        }
        if (!empty($merge)) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        $eventId = $this->route('event') ?? $this->route('eventId') ?? $this->route('id');
        // Handle route model binding where param may be model instance
        if ($eventId instanceof \App\Models\Event) {
            $eventId = $eventId->id;
        }

        return [
            'title' => ['sometimes', 'string', 'max:255'],
            'description' => ['nullable', 'string', 'max:5000'],
            'category' => ['nullable', 'string', 'max:100'],
            'start_datetime' => ['sometimes', 'date'],
            'end_datetime' => ['sometimes', 'date', 'after:start_datetime'],
            'venue_name' => ['nullable', 'string', 'max:255'],
            'venue_address' => ['nullable', 'string', 'max:500'],
            'capacity' => ['sometimes', 'integer', 'min:0'],
            'status' => ['sometimes', 'string', 'in:draft,published'],
            'is_public' => ['nullable', 'boolean'],
            'isPublic' => ['nullable', 'boolean'],
            'ticket_tiers' => ['nullable', 'array', 'max:10'],
            'ticket_tiers.*.id' => ['nullable', 'integer', Rule::exists('ticket_tiers', 'id')->where(function ($query) use ($eventId) {
                if ($eventId) {
                    $query->where('event_id', $eventId);
                }
            })],
            'ticket_tiers.*.name' => ['required_with:ticket_tiers', 'string', 'max:100'],
            // Free tiers are not supported (ticketing + checkout require
            // price > 0); quantity may be omitted/null (= keep current
            // stock) but an explicit 0 is rejected, never zero stock.
            'ticket_tiers.*.price' => ['required_with:ticket_tiers', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticket_tiers.*.quantity' => ['nullable', 'integer', 'gt:0'],
            'ticket_tiers.*.currency' => ['nullable', 'string', 'size:3', 'alpha'],
            'ticket_tiers.*.status' => ['nullable', 'string', 'in:published,draft,archived'],
            'ticket_tiers.*.is_active' => ['nullable', 'boolean'],
            'ticket_tiers.*.tier_image_url' => ['nullable', 'string', 'max:2048'],
            'ticket_tiers.*.tierImageUrl' => ['nullable', 'string', 'max:2048'],
            'ticket_tiers.*.max_per_customer' => ['nullable', 'integer', 'gt:0'],
            'ticket_tiers.*.tier_order' => ['nullable', 'integer', 'min:0'],
            'ticket_tiers.*.description' => ['nullable', 'string', 'max:2000'],
            'ticket_tiers.*.benefits_description' => ['nullable', 'string', 'max:2000'],
            'confirm_delete_sold_tiers' => ['sometimes', 'boolean'],
            'ticket_tiers.*.sales_start_date' => ['nullable', 'date'],
            'ticket_tiers.*.sales_end_date' => ['nullable', 'date'],
            'ticket_tiers.*.salesStartDate' => ['nullable', 'date'],
            'ticket_tiers.*.salesEndDate' => ['nullable', 'date'],
            'ticket_tiers.*.early_bird_price' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticket_tiers.*.earlyBirdPrice' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticket_tiers.*.early_bird_end_date' => ['nullable', 'date'],
            'ticket_tiers.*.earlyBirdEndDate' => ['nullable', 'date'],
            // PRD 280 alias parity with UpdateTicketTiersRequest.
            'ticket_tiers.*.maxPerCustomer' => ['nullable', 'integer', 'gt:0'],
            'ticket_tiers.*.minPurchase' => ['nullable', 'integer', 'min:1'],
            'ticket_tiers.*.maxPurchase' => ['nullable', 'integer', 'min:1'],
            'ticket_tiers.*.tierOrder' => ['nullable', 'integer', 'min:0'],
            'ticket_tiers.*.benefitsDescription' => ['nullable', 'string', 'max:2000'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            $tiers = $this->input('ticket_tiers');
            if (!is_array($tiers)) {
                return;
            }

            $seenNames = [];
            $seenIds = [];
            foreach ($tiers as $index => $tier) {
                if (! is_array($tier)) {
                    $validator->errors()->add("ticket_tiers.{$index}", 'Each ticket tier must be an object.');
                    continue;
                }
                if (! empty($tier['id'])) {
                    if (in_array((int) $tier['id'], $seenIds, true)) {
                        $validator->errors()->add("ticket_tiers.{$index}.id", 'Duplicate ticket tier in request.');
                    }
                    $seenIds[] = (int) $tier['id'];
                }
                $tierName = $tier['name'] ?? null;
                if (is_string($tierName) && trim($tierName) !== '') {
                    $normalized = strtolower(trim($tierName));
                    if (in_array($normalized, $seenNames, true)) {
                        $validator->errors()->add("ticket_tiers.{$index}.name", 'A tier with this name already exists for this event.');
                    }
                    $seenNames[] = $normalized;
                }
                foreach (['tier_image_url', 'tierImageUrl'] as $imageKey) {
                    if (array_key_exists($imageKey, $tier)
                        && ($imageError = \App\Support\TierImageUrl::error($tier[$imageKey]))) {
                        $validator->errors()->add("ticket_tiers.{$index}.{$imageKey}", $imageError);
                    }
                }
                $earlyBirdPrice = $tier['early_bird_price'] ?? $tier['earlyBirdPrice'] ?? null;
                $price = $tier['price'] ?? null;
                $salesStart = $tier['sales_start_date'] ?? $tier['salesStartDate'] ?? null;
                $salesEnd = $tier['sales_end_date'] ?? $tier['salesEndDate'] ?? null;
                $earlyBirdEnd = $tier['early_bird_end_date'] ?? $tier['earlyBirdEndDate'] ?? null;

                // Require early_bird_end_date when early_bird_price present
                if ($earlyBirdPrice !== null && $earlyBirdPrice !== '' && ($earlyBirdEnd === null || $earlyBirdEnd === '')) {
                    $validator->errors()->add(
                        "ticket_tiers.{$index}.early_bird_end_date",
                        'The early bird end date field is required when early bird price is present.'
                    );
                }

                // early_bird_price must be less than price when both present
                if ($earlyBirdPrice !== null && $earlyBirdPrice !== '' && $price !== null && $price !== '') {
                    if ((float) $earlyBirdPrice >= (float) $price) {
                        $validator->errors()->add(
                            "ticket_tiers.{$index}.early_bird_price",
                            'Early bird price must be less than regular price.'
                        );
                    }
                }

                if ($salesStart && $salesEnd) {
                    try {
                        $start = \Carbon\Carbon::parse($salesStart);
                        $end = \Carbon\Carbon::parse($salesEnd);
                        if ($end->lte($start)) {
                            $validator->errors()->add(
                                "ticket_tiers.{$index}.sales_end_date",
                                'Sales end date must be after sales start date.'
                            );
                        }
                    } catch (\Throwable $e) {}
                }

                if ($earlyBirdEnd && $salesEnd) {
                    try {
                        $earlyEnd = \Carbon\Carbon::parse($earlyBirdEnd);
                        $salesEndDate = \Carbon\Carbon::parse($salesEnd);
                        if ($earlyEnd->gte($salesEndDate)) {
                            $validator->errors()->add(
                                "ticket_tiers.{$index}.early_bird_end_date",
                                'Early bird end date must be before sales end date.'
                            );
                        }
                    } catch (\Throwable $e) {}
                }
            }
        });
    }

    public function messages(): array
    {
        return [
            'ticket_tiers.*.early_bird_price.lt' => 'Early bird price must be less than regular price.',
            'ticket_tiers.*.earlyBirdPrice.lt' => 'Early bird price must be less than regular price.',
            'ticket_tiers.*.sales_end_date.after' => 'Sales end date must be after sales start date.',
            'ticket_tiers.*.salesEndDate.after' => 'Sales end date must be after sales start date.',
            'ticket_tiers.*.early_bird_end_date.after' => 'Early bird end date must be after sales start date.',
            'ticket_tiers.*.earlyBirdEndDate.after' => 'Early bird end date must be after sales start date.',
            'ticket_tiers.*.early_bird_end_date.before' => 'Early bird end date must be before sales end date.',
            'ticket_tiers.*.earlyBirdEndDate.before' => 'Early bird end date must be before sales end date.',
            'ticket_tiers.max' => 'Maximum 10 ticket tiers per event.',
            'ticket_tiers.*.price.gt' => 'Price must be greater than 0 — free tiers are not supported.',
            'ticket_tiers.*.quantity.gt' => 'Quantity must be greater than 0.',
            'ticket_tiers.*.early_bird_price.gt' => 'Early bird price must be greater than 0 — free tiers are not supported.',
            'ticket_tiers.*.earlyBirdPrice.gt' => 'Early bird price must be greater than 0 — free tiers are not supported.',
        ];
    }
}
