<?php

namespace App\Http\Controllers;

use App\Models\Session;
use App\Models\User;
use App\Support\Totp;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;

/**
 * Admin TOTP two-factor enrolment. Contract (frontend
 * TwoFactorSettings / authService):
 *   GET  /api/auth/2fa/status  -> {enabled, pending, required, recovery_codes_remaining}
 *   POST /api/auth/2fa/setup   {password} -> {secret, otpauth_uri}
 *   POST /api/auth/2fa/confirm {password, code} -> {recovery_codes[]}
 *   POST /api/auth/2fa/disable {password, code}
 * Admin-only: the settings UI is admin-only and a non-admin gets
 * the same 403 the frontend maps to its admin-only message.
 * Login enforcement lives in AuthController::login().
 *
 * Setup/confirm/disable all require password re-authentication: a
 * stolen session alone must neither enrol an attacker's
 * authenticator (locking the real admin behind a factor they do
 * not hold, with recovery codes the attacker owns) nor strip the
 * existing factor. Enabling or disabling also revokes every OTHER
 * session/PAT, so credentials issued under the old factor state
 * do not survive the change.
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

    /** Password re-auth gate shared by setup/confirm/disable. */
    private function passwordOr422(Request $request): ?JsonResponse
    {
        $validated = $request->validate([
            'password' => ['required', 'string', 'max:72'],
        ]);
        if (! Hash::check($validated['password'], (string) $request->user()->passwordHash)) {
            return response()->json([
                'message' => 'Password is incorrect.',
                'errors' => ['password' => ['Password is incorrect.']],
            ], 422);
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
            'required' => \App\Http\Middleware\BearerTokenAuth::requireAdminTwoFactor(),
            'recovery_codes_remaining' => $user->hasTwoFactorEnabled()
                ? count($user->getTwoFactorRecoveryCodes()) : 0,
        ]);
    }

    public function setup(Request $request): JsonResponse
    {
        if ($error = $this->adminOr403($request)) {
            return $error;
        }
        if ($error = $this->passwordOr422($request)) {
            return $error;
        }
        $user = $request->user();
        if ($user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is already enabled.'], 422);
        }

        $secret = Totp::generateSecret();
        // Pending only: login is not gated until confirm() succeeds.
        // Conditional claim (not-enabled) so a setup racing a
        // confirm cannot downgrade an enabled factor.
        \App\Support\AbortedConnectionGuard::clear('auth.2fa_setup', (string) $user->id);
        if (! $user->beginTwoFactorSetup($secret)) {
            return response()->json(['message' => 'Two-factor is already enabled.'], 422);
        }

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
        if ($error = $this->passwordOr422($request)) {
            return $error;
        }
        $user = $request->user();
        if ($user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is already enabled.'], 422);
        }
        if (! $user->hasPendingTwoFactor()) {
            return response()->json([
                'message' => 'Start two-factor setup first.',
                'errors' => ['code' => ['Start two-factor setup first.']],
            ], 422);
        }

        $recoveryCodes = self::generateRecoveryCodes();
        // Atomic conditional claim in the model: replay-checked
        // TOTP + enable in one autocommit UPDATE (the confirming
        // code cannot be replayed at login, nor confirmed twice
        // concurrently) — no transaction/lock shape (25P02).
        \App\Support\AbortedConnectionGuard::clear('auth.2fa_confirm', (string) $user->id);
        if (! $user->confirmTwoFactorSetup($validated['code'], $recoveryCodes)) {
            return response()->json([
                'message' => 'That code was not accepted.',
                'errors' => ['code' => ['That code was not accepted. Check your authenticator app and try again.']],
            ], 422);
        }
        $this->revokeOtherCredentials($request, $user);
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
            'code' => ['required', 'string', 'max:32'],
        ]);
        $user = $request->user();
        if (! $user->hasTwoFactorEnabled()) {
            return response()->json(['message' => 'Two-factor is not enabled.'], 422);
        }
        // Password re-authentication: a stolen session alone must
        // not be able to strip the second factor.
        if ($error = $this->passwordOr422($request)) {
            return $error;
        }
        \App\Support\AbortedConnectionGuard::clear('auth.2fa_disable', (string) $user->id);
        if (! $user->verifyTwoFactorCode($validated['code'])) {
            return response()->json([
                'message' => 'That code was not accepted.',
                'errors' => ['code' => ['That code was not accepted. Check your authenticator app and try again.']],
            ], 422);
        }

        // Conditional on the verified secret snapshot; a concurrent
        // disable reaching the same end state is still success.
        $user->disableTwoFactor();
        $this->revokeOtherCredentials($request, $user);
        Log::info('admin two-factor disabled', ['user_id' => $user->id]);

        return response()->json([
            'message' => 'Two-factor authentication disabled.',
            'enabled' => false,
        ]);
    }

    /**
     * Revoke every credential except the one making this request:
     * other custom bearer Sessions and other Sanctum PATs. The
     * current session/token stays usable so the admin is not
     * signed out by their own enrolment change.
     */
    private function revokeOtherCredentials(Request $request, User $user): void
    {
        $currentSession = $request->attributes->get('auth_session');
        if (! $currentSession instanceof Session) {
            $header = (string) $request->header('Authorization', '');
            if (str_starts_with($header, 'Bearer ') && ! str_contains(substr($header, 7), '|')) {
                $currentSession = Session::where('token', hash('sha256', substr($header, 7)))
                    ->where('userId', $user->id)
                    ->first();
            }
        }
        $others = $user->sessions()->whereNull('revokedAt');
        if ($currentSession) {
            $others->where('id', '!=', $currentSession->id);
        }
        $others->update(['revokedAt' => now()]);

        if (! method_exists($user, 'tokens')) {
            return;
        }
        // No Schema introspection, no enclosing transaction:
        // personal_access_tokens is migration-guaranteed and
        // tokenable_id was converged to varchar on Postgres
        // (2026_12_19_000001); autocommit means a caught 22P02
        // from a legacy bigint column cannot poison later
        // statements. The 2FA change has already landed and
        // custom sessions are revoked above, so a PAT failure
        // must not 500 it: retry once, then log.
        $delete = function () use ($user) {
            $tokens = $user->tokens();
            $currentTokenId = $user->currentAccessToken()?->id ?? null;
            if ($currentTokenId) {
                $tokens->where('id', '!=', $currentTokenId);
            }
            $tokens->delete();
        };
        try {
            $delete();
        } catch (\Illuminate\Database\QueryException $e) {
            if ((string) $e->getCode() === '22P02') {
                return; // legacy bigint tokenable_id: no PAT can exist
            }
            try {
                \App\Support\AbortedConnectionGuard::clear('auth.2fa_pat_revoke', (string) $user->id);
                $delete();
            } catch (\Throwable) {
                Log::error('two-factor: PAT revocation failed', [
                    'user_id' => $user->id, 'error' => $e->getMessage(),
                ]);
            }
        }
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
