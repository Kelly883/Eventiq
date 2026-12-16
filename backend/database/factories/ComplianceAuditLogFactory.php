<?php

namespace Database\Factories;

use App\Features\Compliance\Models\AuditLog;

/** @extends AuditLogFactory */
class ComplianceAuditLogFactory extends AuditLogFactory
{
    protected $model = AuditLog::class;
}
