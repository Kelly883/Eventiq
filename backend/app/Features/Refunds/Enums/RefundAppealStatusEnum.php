<?php

namespace App\Features\Refunds\Enums;

enum RefundAppealStatusEnum: string
{
    case PENDING = 'pending';
    case APPROVED = 'approved';
    case REJECTED = 'rejected';
}
