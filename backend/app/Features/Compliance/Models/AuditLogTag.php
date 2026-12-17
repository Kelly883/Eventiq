<?php

namespace App\Features\Compliance\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class AuditLogTag extends Model
{
    use HasUuids;

    protected $table = 'audit_log_tags';

    // Table has created_at only (no updated_at).
    const UPDATED_AT = null;

    protected $fillable = [
        'audit_log_id',
        'tag',
        'created_by',
    ];

    protected $casts = [
        'created_at' => 'datetime',
    ];

    public function auditLog(): BelongsTo
    {
        return $this->belongsTo(AuditLog::class, 'audit_log_id');
    }
}
