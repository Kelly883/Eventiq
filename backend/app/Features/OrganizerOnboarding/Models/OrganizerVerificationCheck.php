<?php

namespace App\Features\OrganizerOnboarding\Models;

use App\Models\Organizer;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** One KYC/KYB/AML attempt or screening. Masked subjects only. */
class OrganizerVerificationCheck extends Model
{
    protected $fillable = [
        'organizer_id', 'type', 'provider', 'status', 'reference',
        'subject_last4', 'subject_hash', 'name_match', 'dob_match',
        'risk_level', 'result_code', 'metadata', 'reviewed_by',
        'reviewed_at', 'review_note', 'expires_at',
    ];

    protected $casts = [
        'name_match' => 'boolean',
        'dob_match' => 'boolean',
        'metadata' => 'array',
        'reviewed_at' => 'datetime',
        'expires_at' => 'datetime',
    ];

    protected $hidden = ['subject_hash'];

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    /** Admin/organizer-safe shape: no hash, no raw subject. */
    public function toSafeArray(): array
    {
        return [
            'id' => $this->id,
            'organizerId' => $this->organizer_id,
            'type' => $this->type,
            'provider' => $this->provider,
            'status' => $this->status,
            'reference' => $this->reference,
            'subjectLast4' => $this->subject_last4,
            'nameMatch' => $this->name_match,
            'dobMatch' => $this->dob_match,
            'riskLevel' => $this->risk_level,
            'resultCode' => $this->result_code,
            'metadata' => \App\Support\AuditSanitizer::sanitizeJsonField($this->metadata),
            'reviewedAt' => $this->reviewed_at?->toISO8601String(),
            'expiresAt' => $this->expires_at?->toISO8601String(),
            'createdAt' => $this->created_at?->toISO8601String(),
        ];
    }
}
