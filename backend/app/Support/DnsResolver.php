<?php

namespace App\Support;

/**
 * Single seam for DNS resolution so webhook SSRF checks stay fail-closed
 * in production while tests can bind a deterministic resolver instead of
 * depending on live DNS for example.com (a transient resolver failure
 * otherwise turns webhook-creation tests into 422s — the suspected cause
 * of the 2026-12-17 CI backend failure on d9c432da, whose suite passes
 * locally in both declaration and random order).
 */
class DnsResolver
{
    /**
     * Resolve a hostname to all of its A + AAAA addresses, or an empty
     * array when resolution fails (callers must treat that as blocked).
     *
     * @return array<int,string>
     */
    public function resolveAll(string $host): array
    {
        $ips = [];
        $records = @dns_get_record($host, DNS_A + DNS_AAAA);
        foreach ($records ?: [] as $record) {
            if (! empty($record['ip'])) {
                $ips[] = $record['ip'];
            }
            if (! empty($record['ipv6'])) {
                $ips[] = $record['ipv6'];
            }
        }
        if ($ips === []) {
            $byName = gethostbynamel($host);
            $ips = $byName === false ? [] : $byName;
        }

        return array_values(array_unique($ips));
    }
}
