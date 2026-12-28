<?php

namespace Tests\Feature;

use App\Features\admin\Resources\AuditLogResource;
use App\Models\AuditLog;
use App\Support\AuditSanitizer;
use Illuminate\Http\Request;
use Tests\TestCase;

class AdminAuditScrubTest extends TestCase
{
    public function test_sql_and_db_metadata_are_scrubbed(): void
    {
        $dirty = 'SQLSTATE[25P02]: In failed sql transaction (Connection: pgsql, Host: ep-x-pooler.c-5.us-east-2.aws.neon.tech, Port: 5432, Database: neondb, SQL: insert into "ticket_tiers" values (1))';
        $clean = AuditSanitizer::sanitizeString($dirty);
        $this->assertStringNotContainsString('SQLSTATE', $clean);
        $this->assertStringNotContainsString('neon.tech', $clean);
        $this->assertStringNotContainsString('ticket_tiers', $clean);
        $this->assertStringNotContainsString('neondb', $clean);

        $meta = AuditSanitizer::sanitizeValue(['sql' => 'select * from users', 'host' => 'db.internal', 'ok' => 'yes']);
        $this->assertSame('[REDACTED]', $meta['sql']);
        $this->assertSame('[REDACTED]', $meta['host']);
        $this->assertSame('yes', $meta['ok']);
    }

    public function test_failed_status_is_not_reported_as_success(): void
    {
        $log = new AuditLog([
            'action' => 'event.created',
            'status' => 'success',
            'error_message' => 'SQLSTATE[23505] duplicate key insert into "events" values (1)',
            'description' => 'failed insert into "events"',
        ]);
        $out = (new AuditLogResource($log))->toArray(Request::create('/'));
        $this->assertSame('failure', $out['status']);
        $this->assertStringNotContainsString('SQLSTATE', $out['errorMessage']);
        $this->assertStringNotContainsString('insert into', $out['description']);

        $legacy = new AuditLog(['action' => 'x', 'status' => 'failed']);
        $this->assertSame('failure', (new AuditLogResource($legacy))->toArray(Request::create('/'))['status']);
    }
}
