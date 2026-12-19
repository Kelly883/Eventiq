<?php

namespace App\Services\VirusScanning;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Log;

class VirusScanner
{
    private ?VirusScannerInterface $scanner = null;

    /** Set when a scanner is configured but failing: fail closed. */
    private ?string $configuredButUnavailable = null;

    public function __construct()
    {
        $this->resolveScanner();
    }

    public function scan(UploadedFile $file): ScanResult
    {
        if ($this->scanner === null && $this->configuredButUnavailable === null) {
            $this->resolveScanner();
        }

        if ($this->configuredButUnavailable !== null) {
            Log::alert('Configured virus scanner unavailable — rejecting upload (fail closed)', [
                'reason' => $this->configuredButUnavailable,
            ]);

            return ScanResult::unavailable($this->configuredButUnavailable);
        }

        if ($this->scanner === null) {
            Log::alert('No virus scanner available — rejecting upload (fail closed)');

            return ScanResult::unavailable('No virus scanner configured');
        }

        return $this->scanner->scan($file);
    }

    public function isAvailable(): bool
    {
        if ($this->scanner === null && $this->configuredButUnavailable === null) {
            $this->resolveScanner();
        }

        return $this->configuredButUnavailable === null
            && $this->scanner !== null && $this->scanner->isAvailable();
    }

    private function resolveScanner(): void
    {
        // 1. VirusTotal, when configured. A configured-but-failing
        // scanner must NOT silently downgrade to basic validation:
        // that is exactly the outage an attacker would wait for.
        if (! empty(config('services.virustotal.api_key'))) {
            try {
                $apiScanner = new VirusTotalScanner();
                if ($apiScanner->isAvailable()) {
                    $this->scanner = $apiScanner;
                    Log::info('Using VirusTotal scanner');

                    return;
                }
                $this->configuredButUnavailable = 'VirusTotal is configured but unavailable';
            } catch (\Throwable $e) {
                $this->configuredButUnavailable = 'VirusTotal is configured but failed to initialise: ' . $e->getMessage();
            }
            Log::alert('VirusTotal configured but unavailable — uploads will be rejected', [
                'reason' => $this->configuredButUnavailable,
            ]);

            return;
        }

        // 2. ClamAV when its binary is present (existing deployments
        // rely on presence); when explicitly enabled but missing,
        // same fail-closed rule as VirusTotal.
        $clamAvEnabled = filter_var(config('services.clamav.enabled', false), FILTER_VALIDATE_BOOLEAN);
        try {
            $clamAvScanner = new ClamAvVirusScanner();
            if ($clamAvScanner->isAvailable()) {
                $this->scanner = $clamAvScanner;
                Log::info('Using ClamAV scanner');

                return;
            }
            if ($clamAvEnabled) {
                $this->configuredButUnavailable = 'ClamAV is enabled but unavailable';
            }
        } catch (\Throwable $e) {
            if ($clamAvEnabled) {
                $this->configuredButUnavailable = 'ClamAV is enabled but failed to initialise: ' . $e->getMessage();
            }
        }
        if ($this->configuredButUnavailable !== null) {
            Log::alert('ClamAV enabled but unavailable — uploads will be rejected', [
                'reason' => $this->configuredButUnavailable,
            ]);

            return;
        }

        // 3. Nothing configured: basic image validation only. The
        // upload controller additionally validates image content.
        $this->scanner = new BasicImageScanner();
        Log::info('Using basic image scanner fallback (no VirusTotal/ClamAV configured)');
    }
}
