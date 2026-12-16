<?php

namespace App\Features\Refunds\Models;

use App\Features\Refunds\Enums\RefundAppealStatusEnum;
use App\Models\User;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;

class RefundAppeal extends Model
{
    use HasFactory, HasUuids, SoftDeletes;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'refund_request_id', 'user_id', 'appeal_reason', 'status',
        'reviewed_by', 'review_notes', 'reviewed_at',
    ];

    protected $casts = [
        'status' => RefundAppealStatusEnum::class,
        'reviewed_at' => 'datetime',
    ];

    public static function newFactory()
    {
        return \Database\Factories\RefundAppealFactory::new();
    }

    public function refundRequest(): BelongsTo { return $this->belongsTo(RefundRequest::class); }
    public function user(): BelongsTo { return $this->belongsTo(User::class); }
    public function reviewer(): BelongsTo { return $this->belongsTo(User::class, 'reviewed_by'); }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopePending($query)
    {
        return $query->where('status', RefundAppealStatusEnum::PENDING->value);
    }
}
