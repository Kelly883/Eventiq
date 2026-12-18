@component('mail::message')
# New ticket sale

Good news — tickets were just sold for one of your events.

**Event:** {{ $eventTitle }}
**Tickets:** {{ $ticketCount }}
**Total:** {{ $currency }} {{ number_format((float) $totalAmount, 2) }}
**Order:** {{ $orderId }}

@component('mail::button', ['url' => rtrim(config('app.frontend_url', config('app.url')), '/') . '/organizer/events'])
View your events
@endcomponent

You can turn these notifications off in your organizer profile settings.

Thanks,<br>
{{ config('app.name') }}
@endcomponent
