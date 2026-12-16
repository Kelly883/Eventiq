<?php

namespace Database\Factories;

use App\Models\AuditLog;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * Factory for the shared audit_logs table. Defaults to App\Models\AuditLog;
 * use ->forModel() style overrides via Compliance model newFactory, which
 * points here too (same table/columns).
 *
 * @extends Factory<AuditLog>
 */
class AuditLogFactory extends Factory
{
    protected $model = AuditLog::class;

    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => null,
            'status' => 'success',
            'compliance_classification' => 'internal',
            'metadata' => [],
            'changed_fields' => [],
        ];
    }
}
