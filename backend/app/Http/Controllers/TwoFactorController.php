<?php
namespace App\Http\Controllers;

use App\Support\TotpService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\Hash;

/** Admin TOTP 2FA: setup -> confirm (recovery codes once) -> login gate. */
class TwoFactorController extends Controller
{
    public function setup(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user->isAdmin()) return response()->json(['message' => 'Admins only.'], 403);
        $secret = TotpService::generateSecret();
        $user->forceFill(['two_factor_secret' => Crypt::encryptString($secret), 'two_factor_confirmed_at' => null])->save();
        return response()->json(['secret' => $secret, 'otpauth_uri' => TotpService::otpauthUri($secret, $user->email)]);
    }

    public function confirm(Request $request): JsonResponse
    {
        $request->validate(['code' => ['required', 'string', 'max:10']]);
        $user = $request->user();
        if (!$user->isAdmin() || !$user->two_factor_secret) return response()->json(['message' => 'Start 2FA setup first.'], 422);
        $secret = Crypt::decryptString($user->two_factor_secret);
        if (!TotpService::verify($secret, $request->input('code'))) {
            return response()->json(['message' => 'Invalid code.'], 422);
        }
        $codes = TotpService::generateRecoveryCodes();
        $user->forceFill([
            'two_factor_confirmed_at' => now(),
            'two_factor_recovery_codes' => Crypt::encryptString(json_encode(array_map([TotpService::class, 'hashRecoveryCode'], $codes))),
        ])->save();
        return response()->json(['message' => 'Two-factor authentication enabled.', 'recovery_codes' => $codes]);
    }

    public function disable(Request $request): JsonResponse
    {
        $request->validate(['password' => ['required', 'string'], 'code' => ['required', 'string', 'max:20']]);
        $user = $request->user();
        if (!Hash::check($request->input('password'), $user->passwordHash)) {
            return response()->json(['message' => 'Invalid password.'], 422);
        }
        if (!self::verifyUserCode($user, $request->input('code'), consumeRecovery: true)) {
            return response()->json(['message' => 'Invalid code.'], 422);
        }
        $user->forceFill(['two_factor_secret' => null, 'two_factor_recovery_codes' => null, 'two_factor_confirmed_at' => null])->save();
        return response()->json(['message' => 'Two-factor authentication disabled.']);
    }

    public function status(Request $request): JsonResponse
    {
        $user = $request->user();
        return response()->json(['enabled' => (bool) ($user->two_factor_confirmed_at ?? null), 'is_admin' => $user->isAdmin()]);
    }

    /** TOTP or one-time recovery code (consumed on use). */
    public static function verifyUserCode($user, ?string $code, bool $consumeRecovery = true): bool
    {
        if (!$code || !$user->two_factor_secret) return false;
        try { $secret = Crypt::decryptString($user->two_factor_secret); } catch (\Throwable) { return false; }
        if (TotpService::verify($secret, $code)) return true;
        if (!$user->two_factor_recovery_codes) return false;
        try { $hashes = json_decode(Crypt::decryptString($user->two_factor_recovery_codes), true) ?: []; } catch (\Throwable) { return false; }
        $hash = TotpService::hashRecoveryCode($code);
        if (!in_array($hash, $hashes, true)) return false;
        if ($consumeRecovery) {
            $hashes = array_values(array_diff($hashes, [$hash]));
            $user->forceFill(['two_factor_recovery_codes' => Crypt::encryptString(json_encode($hashes))])->save();
        }
        return true;
    }
}
