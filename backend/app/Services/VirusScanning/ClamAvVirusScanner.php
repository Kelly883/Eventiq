<?php

namespace App\Services\VirusScanning;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Process;

class ClamAvVirusScanner implements VirusScannerInterface
{
    private string $clamscanPath;

    private int $timeoutSeconds;

    public function __construct()
    {
        $this->clamscanPath = trim((string) config('services.clamav.path', '/usr/bin/clamscan'));
        // Bound every clamscan invocation: a crafted file must not pin a
        // PHP worker indefinitely (exec() has no timeout and
        // max_execution_time does not cover time spent in child
        // processes). Clamp config to a sane 1-60s window.
        $this->timeoutSeconds = max(1, min(60, (int) config('services.clamav.timeout', 10)));
    }

    public function isAvailable(): bool
    {
        if (!file_exists($this->clamscanPath) || !is_executable($this->clamscanPath)) {
            return false;
        }

        try {
            $result = Process::timeout($this->timeoutSeconds)
                ->run([$this->clamscanPath, '--version']);

            return $result->exitCode() === 0 && trim($result->output()) !== '';
        } catch (\Throwable $e) {
            Log::warning('ClamAV availability check failed', ['error' => $e->getMessage()]);

            return false;
        }
    }

    public function scan(UploadedFile $file): ScanResult
    {
        if (!$this->isAvailable()) {
            return ScanResult::unavailable('ClamAV scanner is not available');
        }

        $tempPath = $file->getRealPath();

        if (!$tempPath || !file_exists($tempPath)) {
            return ScanResult::unavailable('Temporary file not found');
        }

        try {
            // Argument array (no shell) + hard timeout. On timeout the
            // Process facade throws ProcessTimedOutException, caught
            // below and reported unavailable (fail-closed upstream).
            $result = Process::timeout($this->timeoutSeconds)
                ->run([$this->clamscanPath, '--no-summary', $tempPath]);
            $returnCode = $result->exitCode();
            $rawOutput = trim($result->output() . "\n" . $result->errorOutput());

            // ClamAV return codes: 0 = clean, 1 = infected, 2 = error
            if ($returnCode === 0) {
                return ScanResult::clean('clamav');
            }

            if ($returnCode === 1) {
                $threatName = $this->parseThreatName($rawOutput);

                return ScanResult::infected($threatName, $rawOutput);
            }

            Log::warning('ClamAV scan error', ['return_code' => $returnCode, 'output' => $rawOutput]);

            return ScanResult::unavailable("ClamAV scan failed with code {$returnCode}: {$rawOutput}");
        } catch (\Throwable $e) {
            Log::error('ClamAV scan exception', ['error' => $e->getMessage()]);

            return ScanResult::unavailable($e->getMessage());
        }
    }

    private function parseThreatName(string $rawOutput): ?string
    {
        if (preg_match('/: (.+?) FOUND$/', $rawOutput, $matches)) {
            return $matches[1];
        }

        return 'Unknown threat';
    }
}
