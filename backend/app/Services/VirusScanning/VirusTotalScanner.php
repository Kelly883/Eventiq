<?php

namespace App\Services\VirusScanning;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class VirusTotalScanner implements VirusScannerInterface
{
    private string $apiKey;
    private string $baseUrl;

    public function __construct()
    {
        $this->apiKey = (string) config('services.virustotal.api_key');
        $this->baseUrl = rtrim((string) config('services.virustotal.base_url', 'https://www.virustotal.com/api/v3'), '/');
    }

    public function isAvailable(): bool
    {
        return !empty($this->apiKey);
    }

    public function scan(UploadedFile $file): ScanResult
    {
        if (!$this->isAvailable()) {
            return ScanResult::unavailable('VirusTotal API key not configured');
        }

        try {
            $fileHash = hash_file('sha256', $file->getRealPath());
            
            // First, check if we've already scanned this file
            $reportResponse = Http::withHeaders([
                'x-apikey' => $this->apiKey,
            ])->connectTimeout(3)->timeout(8)->get("{$this->baseUrl}/files/{$fileHash}");

            if ($reportResponse->status() === 429) {
                return $this->rateLimited($reportResponse);
            }

            if ($reportResponse->successful() && $reportResponse->json('data.attributes.analysis_stats')) {
                $stats = $reportResponse->json('data.attributes.analysis_stats');
                $malicious = $stats['malicious'] ?? 0;
                $suspicious = $stats['suspicious'] ?? 0;

                if ($malicious > 0 || $suspicious > 0) {
                    return ScanResult::infected("VirusTotal detected {$malicious} malicious and {$suspicious} suspicious engines");
                }

                return ScanResult::clean('virustotal');
            }

            // Upload file for scanning
            $uploadResponse = Http::withHeaders([
                'x-apikey' => $this->apiKey,
            ])->connectTimeout(3)->timeout(15)->attach(
                'file',
                file_get_contents($file->getRealPath()),
                $file->getClientOriginalName()
            )->post("{$this->baseUrl}/files");

            if ($uploadResponse->status() === 429) {
                return $this->rateLimited($uploadResponse);
            }

            if (!$uploadResponse->successful()) {
                Log::alert('VirusTotal configured but upload failed — scan unavailable, upload will be rejected', ['status' => $uploadResponse->status()]);
                return ScanResult::unavailable('Failed to upload to VirusTotal');
            }

            $uploadData = $uploadResponse->json('data');
            $analysisId = $uploadData['id'] ?? null;

            if (!$analysisId) {
                Log::alert('VirusTotal configured but returned no analysis ID — scan unavailable, upload will be rejected');
                return ScanResult::unavailable('No analysis ID returned from VirusTotal');
            }

            // Poll for results (with timeout)
            $maxAttempts = 8;
            $delay = 2; // seconds; total polling bounded well under FPM timeout

            for ($attempt = 0; $attempt < $maxAttempts; $attempt++) {
                sleep($delay);
                
                $analysisResponse = Http::withHeaders([
                    'x-apikey' => $this->apiKey,
                ])->connectTimeout(3)->timeout(5)->get("{$this->baseUrl}/analyses/{$analysisId}");

                if ($analysisResponse->status() === 429) {
                    // Stop polling: every extra call burns the same
                    // quota that just ran out (free tier is a few
                    // requests/minute, and one unknown file already
                    // costs report + upload + polls). The caller
                    // retries after Retry-After, by which time the
                    // hash lookup usually resolves in one call.
                    return $this->rateLimited($analysisResponse);
                }

                if ($analysisResponse->successful()) {
                    $analysis = $analysisResponse->json('data.attributes');
                    $stats = $analysis['stats'] ?? [];
                    $status = $analysis['status'] ?? 'pending';

                    if ($status === 'completed') {
                        $malicious = $stats['malicious'] ?? 0;
                        $suspicious = $stats['suspicious'] ?? 0;

                        if ($malicious > 0 || $suspicious > 0) {
                            return ScanResult::infected("VirusTotal detected {$malicious} malicious and {$suspicious} suspicious engines");
                        }

                        return ScanResult::clean('virustotal');
                    }
                }
            }

            Log::alert('VirusTotal configured but analysis timed out — scan unavailable, upload will be rejected');
            return ScanResult::unavailable('VirusTotal analysis timeout');
        } catch (\Throwable $e) {
            Log::alert('VirusTotal configured but scan threw — scan unavailable, upload will be rejected', ['error' => $e->getMessage()]);
            return ScanResult::unavailable($e->getMessage());
        }
    }

    private function rateLimited($response): ScanResult
    {
        $retryAfter = (int) ($response->header('Retry-After') ?: 60);
        $retryAfter = max(5, min(300, $retryAfter));
        Log::alert('VirusTotal rate-limited — scan unavailable, upload will be rejected', [
            'status' => 429,
            'retry_after' => $retryAfter,
        ]);

        return ScanResult::unavailable('VirusTotal rate limit reached', $retryAfter);
    }
}
