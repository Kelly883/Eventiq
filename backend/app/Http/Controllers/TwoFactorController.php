<?php

namespace App\Http\Controllers;

use App\Support\Totp;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;

/**
 * Admin TOTP two-factor enrolment. Contract (frontend
 * TwoFactorSettings / authService):
 *   GET  /api/auth/2fa/status  -> {enabled, pending, required, recovery_codes_remaining}
 *   POST /api/auth/2fa/setup   -> {secret, otpauth_uri}
 *   POST /api/auth/2fa/confirm {code} -> {recovery_codes[]}
 *   POST /api/auth/2fa/disable {password, code}
 * Admin-only: the settings UI is admin-only and a non-admin gets
 * the same 403 the frontend maps to its admin-only message.
 * Login enforcement lives in AuthController::login().
 */
class TwoFactorController extends Controller
{
    private function adminOr403(Request $request): ?JsonResponse
    {
        $user = $request->user();
        if (! $user || ! $user->isAdmin()) {
            return response()->json([
                'message' => 'Two-factor authentication is available to admin accounts only.',
            ], 403);
        }

        return null;
    }

    public function status(Request $request): JsonResponse
    {
        if ($error = $this->adminOr403($request)) {
            return $error;
        }
        $user = $request->user();

        return response()->json([
            'enabled' => $user->hasTwoFactorEnabled(),
            'pending' => $user->hasPendingTwoFactor(),
            'required' => (bool) config('setup.require_admin_2fa', false),
            'recovery_codes_remaining' => $user->hasTwoFactorEnabled()
                ? count($user->getTwoFactorRecoveryCodes()) : 0,
        ]);
    }

    public function setup(Request $request): JsonResponse
    {
        if ($error = $this->adminOr403($request)) {
            return $error;
        }
        $validated = $request->validate([
            'password' => ['required', 'string', 'max:72'],
        ]);
        $user = $request->user();
        // Password re-authentication: a stolen session alone must
        // not enrol an attacker-known second factor.
        if (! Hash::check($validated['password'], (string) $user->passwordHash)) {
            return response()->json([
                'message' => 'Password is incorrect.',
                'errors' => ['password' => ['Password is incorrect.']],
            ], 422);
        }
        if ($user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is already enabled.'], 422);
        }

        $secret = Totp::generateSecret();
        // Pending only: login is not gated until confirm() succeeds.
        $user->beginTwoFactorSetup($secret);

        return response()->json([
            'secret' => $secret,
            'otpauth_uri' => Totp::otpauthUri(
                $secret,
                (string) $user->email,
                (string) config('app.name', 'Eventiq')
            ),
        ]);
    }

    public function confirm(Request $request): JsonResponse
    {
        if ($error = $this->adminOr403($request)) {
            return $error;
        }
        $validated = $request->validate([
            'password' => ['required', 'string', 'max:72'],
            'code' => ['required', 'string', 'max:32'],
        ]);
        $user = $request->user();
        if (! Hash::check($validated['password'], (string) $user->passwordHash)) {
            return response()->json([
                'message' => 'Password is incorrect.',
                'errors' => ['password' => ['Password is incorrect.']],
            ], 422);
        }
        if ($user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is already enabled.'], 422);
        }
        if (! $user->hasPendingTwoFactor()) {
            return response()->json([
                'message' => 'Start two-factor setup first.',
                'errors' => ['code' => ['Start two-factor setup first.']],
            ], 422);
        }
        $secret = $user->twoFactorSecret();
        if ($secret === null || ! Totp::verify($secret, $validated['code'])) {
            return response()->json([
                'message' => 'That code was not accepted.',
                'errors' => ['code' => ['That code was not accepted. Check your authenticator app and try again.']],
            ], 422);
        }

        $recoveryCodes = self::generateRecoveryCodes();
        $user->enableTwoFactor($secret, $recoveryCodes);
        Log::info('admin two-factor enabled', ['user_id' => $user->id]);

        return response()->json([
            'message' => 'Two-factor authentication enabled.',
            'enabled' => true,
            // Shown once; only hashes are stored.
            'recovery_codes' => $recoveryCodes,
        ]);
    }

    public function disable(Request $request): JsonResponse
    {
        if ($error = $this->adminOr403($request)) {
            return $error;
        }
        $validated = $request->validate([
            'password' => ['required', 'string', 'max:72'],
            'code' => ['required', 'string', 'max:32'],
        ]);
        $user = $request->user();
        if (! $user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is not enabled.'], 422);
        }
        // Password re-authentication: a stolen session alone must
        // not be able to strip the second factor.
        if (! Hash::check($validated['password'], (string) $user->passwordHash)) {
            return response()->json([
                'message' => 'Password is incorrect.',
                'errors' => ['password' => ['Password is incorrect.']],
            ], 422);
        }
        if (! $user->verifyTwoFactorCode($validated['code'])) {
            return response()->json([
                'message' => 'That code was not accepted.',
                'errors' => ['code' => ['That code was not accepted. Check your authenticator app and try again.']],
            ], 422);
        }

        $user->disableTwoFactor();
        Log::info('admin two-factor disabled', ['user_id' => $user->id]);

        return response()->json([
            'message' => 'Two-factor authentication disabled.',
            'enabled' => false,
        ]);
    }

    /** @return string[] e.g. "K7QX2-9M4PD" (50 bits each) */
    private static function generateRecoveryCodes(int $count = 8): array
    {
        $alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
        $codes = [];
        for ($i = 0; $i < $count; $i++) {
            $raw = '';
            for ($j = 0; $j < 10; $j++) {
                $raw .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            }
            $codes[] = substr($raw, 0, 5).'-'.substr($raw, 5);
        }

        return $codes;
    }
}
