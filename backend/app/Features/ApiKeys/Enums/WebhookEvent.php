<?php
namespace App\Features\ApiKeys\Enums;
enum WebhookEvent: string {
    case OrderCreated='order.created'; case OrderUpdated='order.updated';
    case TicketIssued='ticket.issued'; case TicketCheckedIn='ticket.checked_in';
    case PaymentSucceeded='payment.succeeded'; case PaymentFailed='payment.failed';
    case RefundProcessed='refund.processed'; case EventCreated='event.created'; case EventUpdated='event.updated';
    public static function values(): array { return array_column(self::cases(),'value'); }
}
