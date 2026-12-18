<?php

namespace App\Features\Payment\Enums;

enum PaymentStatus: string
{
    case INITIATED = 'initiated';
    case PENDING = 'pending';
    case PROCESSING = 'processing';
    case SUCCESS = 'success';
    case FAILED = 'failed';
    case REFUNDED = 'refunded';
    case PARTIALLY_REFUNDED = 'partially_refunded';
    case EXPIRED = 'expired';
    case REVERSED = 'reversed';
    case REFUND_PENDING = 'refund_pending';
    case REFUND_FAILED = 'refund_failed';
    case CANCELLED = 'cancelled';
    // Written by webhook/callback failure + chargeback handling; without
    // these cases reading such a payment back through the enum cast throws.
    case ABANDONED = 'abandoned';
    case CHARGED_BACK = 'charged_back';
}
