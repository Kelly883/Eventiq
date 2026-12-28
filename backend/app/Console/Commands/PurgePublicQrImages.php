<?php
namespace App\Console\Commands;

use App\Features\Checkout\Models\Ticket;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;

/**
 * Purge legacy public QR images (qrcodes/*) written before the
 * render-on-demand fix, and optionally rotate ticket QR nonces so
 * any leaked image/payload stops verifying.
 *
 * Safe by default: dry-run unless --force. Nonce rotation only with
 * --rotate-nonces --force, future/valid tickets only, chunked; old
 * payloads then fail nonce check and owners re-fetch fresh QR.
 */
class PurgePublicQrImages extends Command
{
    protected $signature = 'qr:purge-public-images
        {--disk=public : Disk to purge (public|s3)}
        {--force : Actually delete / rotate (default dry-run)}
        {--rotate-nonces : Also rotate qr_nonce + payload for valid future tickets}';
    protected $description = 'Purge legacy public qrcodes/* images; optionally rotate QR nonces';

    public function handle(QRCodeService $qr): int
    {
        $disk = (string) $this->option('disk');
        $force = (bool) $this->option('force');
        try {
            $files = Storage::disk($disk)->allFiles('qrcodes');
        } catch (\Throwable $e) {
            $this->error("Cannot list disk {$disk}: {$e->getMessage()}");
            return self::FAILURE;
        }
        $this->info(count($files) . " file(s) under qrcodes/ on disk {$disk}" . ($force ? '' : ' (dry-run)'));
        if ($force && $files) {
            Storage::disk($disk)->delete($files);
            Log::warning('qr.public_images_purged', ['disk' => $disk, 'count' => count($files)]);
            $this->info('Deleted ' . count($files) . ' file(s).');
        }

        if ($this->option('rotate-nonces')) {
            $query = Ticket::query()->where('status', 'valid')
                ->whereHas('event', fn ($q) => $q->where('end_datetime', '>', now()));
            $count = (clone $query)->count();
            $this->info("{$count} valid future ticket(s) eligible for nonce rotation" . ($force ? '' : ' (dry-run)'));
            if ($force) {
                $rotated = 0;
                $query->chunkById(200, function ($tickets) use ($qr, &$rotated) {
                    foreach ($tickets as $ticket) {
                        $meta = $qr->generateForTicketWithMeta($ticket);
                        $ticket->forceFill([
                            'qr_nonce' => $meta['nonce'],
                            'qr_code_data' => $meta['encrypted_payload'],
                            'qr_code_generated_at' => now(),
                        ])->save();
                        $rotated++;
                    }
                });
                Log::warning('qr.nonces_rotated', ['count' => $rotated]);
                $this->info("Rotated {$rotated} ticket QR nonce(s). Owners must re-fetch QR; leaked payloads no longer verify.");
            }
        }
        return self::SUCCESS;
    }
}
