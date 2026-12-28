<?php
namespace App\Features\Refunds\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Signed, expiring, ticket-scoped guest refund tokens.
 * Replaces email-as-credential: the token is emailed to the ticket's
 * attendee address, so possession proves inbox control. Only the
 * SHA-256 hash is stored; signature (APP_KEY HMAC) + DB row both
 * required, so tokens are revocable and expire (default 60 min).
 */
class GuestRefundTokenService
{
    public function issue(string $ticketId, string $email, int $ttlMinutes = 60): string
    {
        $id = (string) Str::uuid();
        $expires = now()->addMinutes($ttlMinutes);
        $payload = self::b64(json_encode(['jti' => $id, 'tid' => $ticketId, 'exp' => $expires->timestamp]));
        $token = $payload . '.' . self::b64(hash_hmac('sha256', $payload, (string) config('app.key'), true));
        DB::table('guest_refund_tokens')->insert([
            'id' => $id, 'ticket_id' => $ticketId,
            'email_hash' => hash('sha256', strtolower(trim($email))),
            'token_hash' => hash('sha256', $token),
            'expires_at' => $expires, 'created_at' => now(), 'updated_at' => now(),
        ]);
        return $token;
    }

    /** Returns the verified email-hash row or null. Optionally consume (single-use). */
    public function verify(?string $token, string $ticketId, bool $consume = false): ?object
    {
        if (!$token || !str_contains($token, '.')) return null;
        [$payload, $sig] = explode('.', $token, 2);
        $expected = self::b64(hash_hmac('sha256', $payload, (string) config('app.key'), true));
        if (!hash_equals($expected, $sig)) return null;
        $data = json_decode(self::unb64($payload) ?: '', true);
        if (!is_array($data) || ($data['tid'] ?? null) !== $ticketId || ($data['exp'] ?? 0) < time()) return null;
        $row = DB::table('guest_refund_tokens')
            ->where('id', $data['jti'] ?? '')->where('ticket_id', $ticketId)
            ->where('token_hash', hash('sha256', $token))
            ->where('expires_at', '>', now())->whereNull('used_at')->first();
        if (!$row) return null;
        if ($consume) {
            $updated = DB::table('guest_refund_tokens')->where('id', $row->id)
                ->whereNull('used_at')->update(['used_at' => now(), 'updated_at' => now()]);
            if ($updated !== 1) return null;
        }
        return $row;
    }

    private static function b64(string $s): string { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }
    private static function unb64(string $s): ?string { $r = base64_decode(strtr($s, '-_', '+/'), true); return $r === false ? null : $r; }
}
