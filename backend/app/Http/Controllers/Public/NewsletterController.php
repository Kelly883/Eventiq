<?php

namespace App\Http\Controllers\Public;

use App\Http\Controllers\Controller;
use App\Models\NewsletterSubscriber;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;

/**
 * Anonymous newsletter subscription. There was previously no backend at all:
 * the homepage NewsletterSection flipped local UI state and claimed "Thanks!
 * We'll keep you updated." with zero persistence. This controller gives the
 * form a real, idempotent, throttled target. Double opt-in (#72):
 * signups are pending until the emailed confirmation link is clicked.
 */
class NewsletterController extends Controller
{
    public function subscribe(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'email' => ['required', 'string', 'email', 'max:255'],
        ]);

        if ($validator->fails()) {
            return response()->json([
                'error' => $validator->errors()->first('email'),
                'message' => 'A valid email address is required.',
            ], 422);
        }

        $email = strtolower(trim($request->input('email')));

        // #72 double opt-in: an address is only 'pending' until the
        // owner clicks the emailed confirmation link, so nobody can
        // subscribe a third party. Generic response either way.
        $hasOptIn = Schema::hasColumn('newsletter_subscribers', 'status');
        $subscriber = NewsletterSubscriber::firstOrNew(['email' => $email]);
        if ($hasOptIn && $subscriber->exists && $subscriber->isConfirmed()) {
            return response()->json(['message' => 'Please check your inbox to confirm your subscription.'], 202);
        }
        // Per-address attempt limit: at most one confirmation mail/hour.
        $recentlySent = $hasOptIn && $subscriber->confirmation_sent_at
            && $subscriber->confirmation_sent_at->greaterThan(now()->subHour());
        if (! $recentlySent) {
            $token = Str::random(64);
            $subscriber->forceFill($hasOptIn ? [
                'email' => $email,
                'status' => NewsletterSubscriber::STATUS_PENDING,
                'confirmation_token_hash' => hash('sha256', $token),
                'confirmation_expires_at' => now()->addDays(7),
                'confirmation_sent_at' => now(),
                'confirmed_at' => null,
            ] : ['email' => $email])->save();
            if ($hasOptIn) {
                $link = rtrim((string) config('app.url'), '/').'/api/newsletter/confirm/'.$token;
                try {
                    Mail::raw("Confirm your EventIQ newsletter subscription within 7 days:\n\n{$link}\n\nIf you did not request this, ignore this email.",
                        fn ($m) => $m->to($email)->subject('Confirm your EventIQ subscription'));
                } catch (\Throwable) {
                    // Signup stays pending; a later attempt re-sends.
                }
            }
        }

        return response()->json(['message' => 'Please check your inbox to confirm your subscription.'], 202);
    }

    /** GET /api/newsletter/confirm/{token} — double opt-in landing. */
    public function confirm(string $token): JsonResponse
    {
        if (! Schema::hasColumn('newsletter_subscribers', 'confirmation_token_hash')
            || strlen($token) < 32 || strlen($token) > 128) {
            return response()->json(['message' => 'This confirmation link is invalid or has expired.'], 404);
        }
        $subscriber = NewsletterSubscriber::where('confirmation_token_hash', hash('sha256', $token))
            ->where('status', NewsletterSubscriber::STATUS_PENDING)
            ->where('confirmation_expires_at', '>', now())
            ->first();
        if (! $subscriber) {
            return response()->json(['message' => 'This confirmation link is invalid or has expired.'], 404);
        }
        $subscriber->forceFill([
            'status' => NewsletterSubscriber::STATUS_CONFIRMED,
            'confirmed_at' => now(),
            'confirmation_token_hash' => null,
            'confirmation_expires_at' => null,
        ])->save();

        return response()->json(['message' => 'Subscription confirmed. Thanks!']);
    }
}
