<?php

namespace App\Features\OrganizerProfile\Models;

use App\Models\Organizer;
use App\Models\User;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Step 192: one attendee following one organizer (unique pair). */
class OrganizerFollow extends Model
{
    protected $fillable = ['user_id', 'organizer_id'];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }
}
