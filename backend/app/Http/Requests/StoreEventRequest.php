<?php

namespace App\Http\Requests;

use App\Models\Organizer;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;

class StoreEventRequest extends FormRequest
{
    public function authorize(): bool
    {
        // 401/403 precede 422: only an organizer profile may create.
        $user = $this->user();
        if (! $user) {
            throw new HttpResponseException(response()->json(['message' => 'Unauthenticated'], 401));
        }
        $hasProfile = ($user->organizer ?? null) !== null
            || Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        if (! $hasProfile) {
            throw new HttpResponseException(response()->json(['message' => 'Forbidden — organizer profile required'], 403));
        }

        return true;
    }

    protected function prepareForValidation(): void
    {
        // Normalize frontend camelCase / split date+time to spec snake_case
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
        // banner_image_url is only set via upload-banner endpoint, not direct payload
        // to prevent arbitrary external URL injection. Silently ignore bannerUrl/banner_image_url in create payload.
        // Frontend sends startDate/startTime/endDate/endTime; spec expects start_datetime/end_datetime
        if (!$this->has('start_datetime') && $this->has('startDate')) {
            $date = $this->input('startDate');
            $time = $this->input('startTime') ?? '00:00:00';
            if (! is_string($date) || ! is_string($time)) {
                $merge['start_datetime'] = $date;
                $date = null;
            }
            if ($date !== null) {
                // Normalize time to H:i:s
                if (preg_match('/^\d{1,2}:\d{2}$/', $time)) {
                    $time .= ':00';
                }
                $merge['start_datetime'] = trim($date . ' ' . $time);
            }
        } elseif (!$this->has('start_datetime') && $this->has('start_date') && !$this->has('start_datetime')) {
            // Legacy start_date -> start_datetime
            $merge['start_datetime'] = $this->input('start_date');
        }
        if (!$this->has('end_datetime') && $this->has('endDate')) {
            $date = $this->input('endDate');
            $time = $this->input('endTime') ?? '23:59:59';
            $invalidEnd = ! is_string($time) || ($date !== null && ! is_string($date));
            if ($invalidEnd) {
                // Keep the bad value so validation returns 422;
                // never fall back to startDate and silently accept.
                $merge['end_datetime'] = $date;
                $date = null;
                $time = '23:59:59';
            }
            if (preg_match('/^\d{1,2}:\d{2}$/', $time)) {
                $time .= ':00';
            }
            // If endDate is empty (frontend fallback to startDate), use start
            if (! $invalidEnd && empty($date) && $this->has('startDate') && is_string($this->input('startDate'))) {
                $date = $this->input('startDate');
            }
            if (! $invalidEnd && !empty($date)) {
                $merge['end_datetime'] = trim($date . ' ' . $time);
            }
        } elseif (!$this->has('end_datetime') && $this->has('end_date')) {
            $merge['end_datetime'] = $this->input('end_date');
        }
        // Ticket tiers: frontend sends ticketTiers
        if ($this->has('ticketTiers') && !$this->has('ticket_tiers')) {
            $merge['ticket_tiers'] = $this->input('ticketTiers');
        }
        // Capacity may come as string
        if ($this->has('capacity') && is_string($this->input('capacity')) && preg_match('/^-?\d+$/', trim($this->input('capacity')))) {
            $merge['capacity'] = (int) trim($this->input('capacity'));
        }
        // isPublic vs status: frontend sends isPublic boolean, backend stores is_public
        if ($this->has('isPublic') && !$this->has('is_public')) {
            $merge['is_public'] = filter_var($this->input('isPublic'), FILTER_VALIDATE_BOOLEAN);
        }

        if (!empty($merge)) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        return [
            'title' => ['required', 'string', 'max:255'],
            'description' => ['nullable', 'string', 'max:5000'],
            'category' => ['nullable', 'string', 'max:100'],
            'start_datetime' => ['required', 'date'],
            'end_datetime' => ['required', 'date', 'after:start_datetime'],
            'venue_name' => ['nullable', 'string', 'max:255'],
            'venue_address' => ['nullable', 'string', 'max:500'],
            'capacity' => ['required', 'integer', 'min:0'],
            'status' => ['required', 'string', 'in:draft,published'],
            'is_public' => ['nullable', 'boolean'],
            'isPublic' => ['nullable', 'boolean'],
            'ticket_tiers' => ['nullable', 'array', 'max:10'],
            'ticket_tiers.*.name' => ['required_with:ticket_tiers', 'string', 'max:100'],
            // Free tiers are not supported (ticketing + checkout require
            // price > 0); quantity may be null (unlimited) but never 0.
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
            'ticket_tiers.*.sales_start_date' => ['nullable', 'date'],
            'ticket_tiers.*.sales_end_date' => ['nullable', 'date'],
            // Also allow camelCase inside tiers for frontend compat
            'ticket_tiers.*.salesStartDate' => ['nullable', 'date'],
            'ticket_tiers.*.salesEndDate' => ['nullable', 'date'],
            'ticket_tiers.*.early_bird_price' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticket_tiers.*.earlyBirdPrice' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'ticket_tiers.*.early_bird_end_date' => ['nullable', 'date'],
            'ticket_tiers.*.earlyBirdEndDate' => ['nullable', 'date'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            $tiers = $this->input('ticket_tiers');
            if (! is_array($tiers)) {
                return;
            }
            $seenNames = [];
            foreach ($tiers as $index => $tier) {
                if (! is_array($tier)) {
                    $validator->errors()->add("ticket_tiers.{$index}", 'Each ticket tier must be an object.');
                    continue;
                }
                $name = $tier['name'] ?? null;
                if (is_string($name) && trim($name) !== '') {
                    $normalized = strtolower(trim($name));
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
                $price = $tier['price'] ?? null;
                $earlyBirdPrice = $tier['early_bird_price'] ?? $tier['earlyBirdPrice'] ?? null;
                $salesStart = $tier['sales_start_date'] ?? $tier['salesStartDate'] ?? null;
                $salesEnd = $tier['sales_end_date'] ?? $tier['salesEndDate'] ?? null;
                $earlyBirdEnd = $tier['early_bird_end_date'] ?? $tier['earlyBirdEndDate'] ?? null;
                if ($earlyBirdPrice !== null && $earlyBirdPrice !== '' && ($earlyBirdEnd === null || $earlyBirdEnd === '')) {
                    $validator->errors()->add("ticket_tiers.{$index}.early_bird_end_date", 'The early bird end date field is required when early bird price is present.');
                }
                if ($earlyBirdPrice !== null && $earlyBirdPrice !== '' && $price !== null && $price !== ''
                    && is_numeric($earlyBirdPrice) && is_numeric($price) && (float) $earlyBirdPrice >= (float) $price) {
                    $validator->errors()->add("ticket_tiers.{$index}.early_bird_price", 'Early bird price must be less than regular price.');
                }
                if ($salesStart && $salesEnd) {
                    try {
                        if (\Carbon\Carbon::parse($salesEnd)->lte(\Carbon\Carbon::parse($salesStart))) {
                            $validator->errors()->add("ticket_tiers.{$index}.sales_end_date", 'Sales end date must be after sales start date.');
                        }
                    } catch (\Throwable $e) {}
                }
                if ($earlyBirdEnd && $salesEnd) {
                    try {
                        if (\Carbon\Carbon::parse($earlyBirdEnd)->gte(\Carbon\Carbon::parse($salesEnd))) {
                            $validator->errors()->add("ticket_tiers.{$index}.early_bird_end_date", 'Early bird end date must be before sales end date.');
                        }
                    } catch (\Throwable $e) {}
                }
            }
        });
    }

    public function messages(): array
    {
        return [
            'title.required' => 'Event title is required.',
            'start_datetime.required' => 'Start date and time are required.',
            'end_datetime.required' => 'End date and time are required.',
            'end_datetime.after' => 'End date must be after start date.',
            'capacity.required' => 'Capacity is required.',
            'status.in' => 'Status must be draft or published.',
            'ticket_tiers.max' => 'Maximum 10 ticket tiers per event.',
            'ticket_tiers.*.price.gt' => 'Price must be greater than 0 — free tiers are not supported.',
            'ticket_tiers.*.quantity.gt' => 'Quantity must be greater than 0.',
            'ticket_tiers.*.early_bird_price.gt' => 'Early bird price must be greater than 0 — free tiers are not supported.',
            'ticket_tiers.*.earlyBirdPrice.gt' => 'Early bird price must be greater than 0 — free tiers are not supported.',
            'ticket_tiers.*.early_bird_price.lt' => 'Early bird price must be less than regular price.',
            'ticket_tiers.*.earlyBirdPrice.lt' => 'Early bird price must be less than regular price.',
            'ticket_tiers.*.sales_end_date.after' => 'Sales end date must be after sales start date.',
            'ticket_tiers.*.salesEndDate.after' => 'Sales end date must be after sales start date.',
            'ticket_tiers.*.early_bird_end_date.after' => 'Early bird end date must be after sales start date.',
            'ticket_tiers.*.earlyBirdEndDate.after' => 'Early bird end date must be after sales start date.',
            'ticket_tiers.*.early_bird_end_date.before' => 'Early bird end date must be before sales end date.',
            'ticket_tiers.*.earlyBirdEndDate.before' => 'Early bird end date must be before sales end date.',
        ];
    }
}
