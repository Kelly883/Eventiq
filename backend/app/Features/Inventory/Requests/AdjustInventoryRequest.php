<?php

namespace App\Features\Inventory\Requests;

use App\Models\Event;
use App\Support\IdGuard;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Support\Facades\Gate;

/**
 * Validation + authorization for PATCH /organizer/events/{eventId}/inventory/adjust.
 *
 * Rules mirror InventoryController::adjust's inline validator exactly.
 * The controller does not type-hint this request yet (its 400 error envelope
 * is the tested contract; a FormRequest would answer 422), so this class is
 * the scaffold for that migration — but authorize() must not be the old
 * unconditional `true`, or adopting it would silently drop the ownership
 * check the controller performs today.
 */
class AdjustInventoryRequest extends FormRequest
{
    public function authorize(): bool
    {
        $user = $this->user();
        if (!$user) {
            return false;
        }

        $eventId = $this->route('eventId');
        $event = is_string($eventId) || is_int($eventId)
            ? (IdGuard::isBigintId((string) $eventId) ? Event::find($eventId) : null)
            : null;

        // Unknown event: let the controller answer its 404 rather than
        // masking it as a 403 here.
        if (!$event) {
            return true;
        }

        return Gate::forUser($user)->allows('update', $event);
    }

    public function rules(): array
    {
        return [
            'tierIdOrWindowId' => 'required|string',
            'newQuantity' => 'required|integer|min:0',
            'reason' => 'nullable|string|max:500',
        ];
    }
}
