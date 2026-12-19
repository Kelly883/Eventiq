<?php

namespace App\Console\Commands;

use App\Features\Checkout\Models\Ticket;
use App\Features\Notifications\Services\InboxNotificationService;
use Illuminate\Console\Command;

/**
 * Event reminders: inbox (+push) for ticket holders of published
 * events starting in the next window (default 24h). Idempotent:
 * dedupe_key reminder:{event_id}:{window} per user, so overlapping
 * scheduler runs never duplicate. Email reminders are gated by
 * email_event_reminders inside the inbox category check (both
 * channels off = no row); no separate reminder mailable exists.
 */
class SendEventReminders extends Command
{
    protected $signature = 'notifications:event-reminders {--hours=24 : Window ahead to remind for}';

    protected $description = 'Send event-start reminders to ticket holders (idempotent)';

    public function handle(InboxNotificationService $inbox): int
    {
        $hours = max(1, (int) $this->option('hours'));
        $from = now();
        $to = now()->addHours($hours);

        $tickets = Ticket::query()
            ->whereIn('status', ['valid'])
            ->whereNotNull('user_id')
            ->whereHas('event', fn ($q) => $q->where('status', 'published')
                ->whereBetween('start_datetime', [$from, $to]))
            ->with('event:id,title,start_datetime')
            ->get(['id', 'user_id', 'event_id']);

        $sent = 0;
        foreach ($tickets->groupBy(fn ($t) => $t->user_id . ':' . $t->event_id) as $group) {
            $ticket = $group->first();
            $event = $ticket->event;
            if (! $event) {
                continue;
            }
            $created = $inbox->notify(
                (string) $ticket->user_id,
                'event_reminder',
                'Reminder: ' . $event->title,
                $event->title . ' starts ' . $event->start_datetime?->diffForHumans() . '.',
                [
                    'event_id' => $event->id,
                    'event_title' => $event->title,
                    'event_date' => $event->start_datetime?->diffForHumans(),
                    'starts_at' => $event->start_datetime?->toIso8601String(),
                    'url' => '/my-tickets',
                ],
                dedupeKey: 'event_reminder:' . $event->id . ':' . $hours . 'h',
                category: 'event_reminders',
            );
            if ($created && $created->wasRecentlyCreated) {
                $sent++;
            }
        }

        $this->info("Event reminders: {$sent} new notification(s) for events starting within {$hours}h.");

        return self::SUCCESS;
    }
}
