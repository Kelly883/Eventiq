<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;

class CheckQRKeyConfiguration extends Command
{
    protected $signature = 'qr:check-key-config';

    protected $description = 'Verify QR_ENCRYPTION_KEY is set, well-formed, and separate from APP_KEY';

    public function handle(): int
    {
        $qrKey = env('QR_ENCRYPTION_KEY');

        // QRCodeEncryptionService is fail-closed: without a valid dedicated
        // key it throws, so QR generation/verification is unavailable
        // rather than silently falling back to APP_KEY.
        if (!$qrKey) {
            $this->error('QR_ENCRYPTION_KEY is not set. QR generation will fail until a dedicated 32-byte base64 key is configured.');
            return 1;
        }

        $decoded = base64_decode($qrKey, true);
        if ($decoded === false || strlen($decoded) !== 32) {
            $this->error('QR_ENCRYPTION_KEY must base64-decode to exactly 32 bytes.');
            return 1;
        }

        if ($qrKey === config('app.key')) {
            $this->error('QR_ENCRYPTION_KEY is identical to APP_KEY. They must be different values.');
            return 1;
        }

        $this->info('QR_ENCRYPTION_KEY is configured, well-formed, and separate from APP_KEY.');
        return 0;
    }
}
