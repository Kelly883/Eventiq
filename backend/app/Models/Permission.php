<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Factories\HasFactory;

class Permission extends Model
{
    use HasFactory;

    protected $fillable = [
        'name',
        'description',
        'group',
        'category',
        'riskLevel',
    ];

    protected $casts = [
        'riskLevel' => 'string',
    ];

    public function roles(): BelongsToMany
    {
        return $this->belongsToMany(Role::class);
    }

    public function users(): BelongsToMany
    {
        return $this->belongsToMany(User::class);
    }

    /** Names that are high-risk even if riskLevel was never classified. */
    public const HIGH_RISK_NAMES = ['audit.view_restricted', 'admin-access'];

    public function isHighRisk(): bool
    {
        return $this->riskLevel === 'high'
            || in_array(strtolower((string) $this->name), self::HIGH_RISK_NAMES, true);
    }

    public function getCategory(): ?string
    {
        return $this->category;
    }
}
