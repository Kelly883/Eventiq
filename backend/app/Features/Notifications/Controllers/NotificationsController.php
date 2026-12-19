<?php

namespace App\Features\Notifications\Controllers;

use App\Features\Notifications\Models\InboxNotification;
use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

/**
 * Notifications inbox API. The user always comes from the bearer
 * token; another user's notification id is a 404, never a 403 leak.
 */
class NotificationsController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'page' => ['sometimes', 'integer', 'min:1'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
            'unread_only' => ['sometimes', 'boolean'],
        ]);

        $userId = $request->user()->id;
        $query = InboxNotification::where('user_id', $userId)
            ->when($request->boolean('unread_only'), fn ($q) => $q->whereNull('read_at'))
            ->latest('created_at')->latest('id');

        $page = $query->paginate($validated['per_page'] ?? 20);

        return response()->json([
            'data' => $page->getCollection()->map(fn (InboxNotification $n) => $n->toPayload())->all(),
            'meta' => [
                'current_page' => $page->currentPage(),
                'last_page' => $page->lastPage(),
                'per_page' => $page->perPage(),
                'total' => $page->total(),
                'unread_count' => $this->unreadCount($userId),
            ],
        ]);
    }

    public function unreadCountEndpoint(Request $request): JsonResponse
    {
        return response()->json([
            'data' => ['unread_count' => $this->unreadCount($request->user()->id)],
        ]);
    }

    public function markRead(Request $request, string $id): JsonResponse
    {
        if (! Str::isUuid($id)) {
            return response()->json(['message' => 'Notification not found.'], 404);
        }
        $notification = InboxNotification::where('user_id', $request->user()->id)
            ->whereKey($id)->first();
        if (! $notification) {
            return response()->json(['message' => 'Notification not found.'], 404);
        }
        if ($notification->read_at === null) {
            $notification->forceFill(['read_at' => now()])->save();
        }

        return response()->json(['data' => $notification->fresh()->toPayload()]);
    }

    public function readAll(Request $request): JsonResponse
    {
        InboxNotification::where('user_id', $request->user()->id)
            ->whereNull('read_at')->update(['read_at' => now()]);

        return response()->json(['data' => ['unread_count' => 0]]);
    }

    private function unreadCount(string $userId): int
    {
        return InboxNotification::where('user_id', $userId)->whereNull('read_at')->count();
    }
}
