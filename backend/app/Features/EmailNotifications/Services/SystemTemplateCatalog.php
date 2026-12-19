<?php

namespace App\Features\EmailNotifications\Services;

/**
 * Canonical system templates. Seeded idempotently by
 * SystemTemplatesSeeder; the same definitions provide the sample
 * variables for test sends and document which placeholders each real
 * mailer / push writer supplies. When no active DB template exists
 * for a type, mailers fall back to their hardcoded Blade/text bodies.
 */
class SystemTemplateCatalog
{
    /** @return array<string, array{name:string,subject:string,html_body:string,variables:array<int,string>,sample:array<string,string>}> */
    public static function email(): array
    {
        $wrap = fn (string $inner) => '<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#0f172a">'
            .$inner.'<p style="color:#64748b;font-size:13px;margin-top:24px">— {{company.name}}</p></div>';

        return [
            'order_confirmation' => [
                'name' => 'Order Confirmation',
                'subject' => 'Your order #{{order.id}} is confirmed',
                'html_body' => $wrap('<h1 style="font-size:22px">Order confirmed</h1>'
                    .'<p>Hi {{user.name}}, your order #{{order.id}} for {{event.title}} has been received.</p>'
                    .'<p>Total: {{order.total}}</p>'),
                'variables' => ['user.name', 'user.email', 'event.title', 'event.date', 'event.venue', 'ticket.code', 'order.id', 'order.total', 'company.name'],
                'sample' => ['user.name' => 'Ada Lovelace', 'user.email' => 'ada@example.com', 'event.title' => 'Lagos Tech Fest', 'event.date' => 'Sat, 20 Dec 2026', 'event.venue' => 'Eko Hotel', 'ticket.code' => 'TKT-EXAMPLE', 'order.id' => 'ORD-EXAMPLE', 'order.total' => 'NGN 15,000.00', 'company.name' => 'Eventiq'],
            ],
            'event_reminder' => [
                'name' => 'Event Reminder',
                'subject' => 'Reminder: {{event.title}} is coming up',
                'html_body' => $wrap('<h1 style="font-size:22px">Don\'t forget</h1>'
                    .'<p>Hi {{user.name}}, {{event.title}} starts {{event.date}} at {{event.venue}}.</p>'),
                'variables' => ['user.name', 'event.title', 'event.date', 'event.venue', 'company.name'],
                'sample' => ['user.name' => 'Ada Lovelace', 'event.title' => 'Lagos Tech Fest', 'event.date' => 'tomorrow', 'event.venue' => 'Eko Hotel', 'company.name' => 'Eventiq'],
            ],
            'welcome_email' => [
                'name' => 'Welcome Email',
                'subject' => 'Welcome to {{company.name}}, {{user.name}}!',
                'html_body' => $wrap('<h1 style="font-size:22px">Welcome aboard</h1>'
                    .'<p>Hi {{user.name}}, you\'re all set to start exploring events.</p>'),
                'variables' => ['user.name', 'user.email', 'company.name'],
                'sample' => ['user.name' => 'Ada Lovelace', 'user.email' => 'ada@example.com', 'company.name' => 'Eventiq'],
            ],
            'ticket_delivery' => [
                'name' => 'Ticket Delivery',
                'subject' => 'Your ticket for {{event.title}}',
                'html_body' => $wrap('<h1 style="font-size:22px">Your ticket</h1>'
                    .'<p>Hi {{user.name}}, here is your ticket for {{event.title}}.</p>'
                    .'<p>Ticket code: <strong>{{ticket.code}}</strong></p>'),
                'variables' => ['user.name', 'event.title', 'ticket.code', 'company.name'],
                'sample' => ['user.name' => 'Ada Lovelace', 'event.title' => 'Lagos Tech Fest', 'ticket.code' => 'TKT-EXAMPLE', 'company.name' => 'Eventiq'],
            ],
            'refund_requested' => [
                'name' => 'Refund Request Received',
                'subject' => 'Refund Request Received - {{refund.reference}}',
                'html_body' => $wrap('<h1 style="font-size:22px">Refund request received</h1>'
                    .'<p>Your refund request has been received and is being processed.</p>'
                    .'<p>Reference: <strong>{{refund.reference}}</strong><br>Amount: {{refund.amount}}<br>Status: {{refund.status}}</p>'),
                'variables' => ['refund.reference', 'refund.amount', 'refund.status', 'company.name'],
                'sample' => ['refund.reference' => 'REF-EXAMPLE', 'refund.amount' => 'NGN 15,000.00', 'refund.status' => 'Pending', 'company.name' => 'Eventiq'],
            ],
            'refund_requested_organizer' => [
                'name' => 'New Refund Request (Organizer)',
                'subject' => 'New Refund Request - {{refund.reference}}',
                'html_body' => $wrap('<h1 style="font-size:22px">New refund request</h1>'
                    .'<p>A refund request was submitted for {{event.title}}.</p>'
                    .'<p>Reference: <strong>{{refund.reference}}</strong><br>Amount: {{refund.amount}}</p>'),
                'variables' => ['event.title', 'refund.reference', 'refund.amount', 'company.name'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'refund.reference' => 'REF-EXAMPLE', 'refund.amount' => 'NGN 15,000.00', 'company.name' => 'Eventiq'],
            ],
            'refund_status_updated' => [
                'name' => 'Refund Status Updated',
                'subject' => 'Refund Status Updated - {{refund.reference}}',
                'html_body' => $wrap('<h1 style="font-size:22px">Refund status updated</h1>'
                    .'<p>Your refund {{refund.reference}} is now <strong>{{refund.status}}</strong>.</p>'
                    .'<p>Amount: {{refund.amount}}</p>'),
                'variables' => ['refund.reference', 'refund.amount', 'refund.status', 'company.name'],
                'sample' => ['refund.reference' => 'REF-EXAMPLE', 'refund.amount' => 'NGN 15,000.00', 'refund.status' => 'Completed', 'company.name' => 'Eventiq'],
            ],
            'ticket_sale' => [
                'name' => 'Ticket Sale (Organizer)',
                'subject' => 'New ticket sale — {{event.title}}',
                'html_body' => $wrap('<h1 style="font-size:22px">New ticket sale</h1>'
                    .'<p>{{ticket.count}} ticket(s) sold for {{event.title}}.</p>'
                    .'<p>Total: {{order.total}} (order {{order.id}})</p>'),
                'variables' => ['event.title', 'ticket.count', 'order.id', 'order.total', 'company.name'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'ticket.count' => '2', 'order.id' => 'ORD-EXAMPLE', 'order.total' => 'NGN 15,000.00', 'company.name' => 'Eventiq'],
            ],
            'password_reset' => [
                'name' => 'Password Reset',
                'subject' => 'Reset your {{company.name}} password',
                'html_body' => $wrap('<h1 style="font-size:22px">Reset your password</h1>'
                    .'<p>You are receiving this email because we received a password reset request for your account.</p>'
                    .'<p><a href="{{reset.url}}" style="display:inline-block;padding:10px 20px;background:#6366f1;color:#ffffff;text-decoration:none;border-radius:5px">Reset Password</a></p>'
                    .'<p>This link expires in {{reset.expire_minutes}} minutes. If you did not request a password reset, no further action is required.</p>'),
                'variables' => ['reset.url', 'reset.expire_minutes', 'company.name'],
                'sample' => ['reset.url' => 'https://example.com/reset-password?token=example', 'reset.expire_minutes' => '60', 'company.name' => 'Eventiq'],
            ],
            'email_change_verification' => [
                'name' => 'Email Change Verification',
                'subject' => 'Verify your new email address',
                'html_body' => $wrap('<h1 style="font-size:22px">Verify your new email</h1>'
                    .'<p>You asked to change the email address on your {{company.name}} account to this address.</p>'
                    .'<p><a href="{{verify.url}}" style="display:inline-block;padding:10px 20px;background:#6366f1;color:#ffffff;text-decoration:none;border-radius:5px">Verify email change</a></p>'
                    .'<p>This link expires in 60 minutes and can be used once. If you did not request this, no further action is required.</p>'),
                'variables' => ['verify.url', 'company.name'],
                'sample' => ['verify.url' => 'https://example.com/verify-email?token=example', 'company.name' => 'Eventiq'],
            ],
        ];
    }

    /** @return array<string, array{name:string,title:string,body:string,variables:array<int,string>,sample:array<string,string>}> */
    public static function push(): array
    {
        return [
            'order_confirmation' => [
                'name' => 'Order Confirmation',
                'title' => 'Order Confirmed',
                'body' => 'Your order for {{event.title}} is confirmed. View your tickets.',
                'variables' => ['event.title', 'order.id'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'order.id' => 'ORD-EXAMPLE'],
            ],
            'event_reminder' => [
                'name' => 'Event Reminder',
                'title' => 'Event coming up',
                'body' => '{{event.title}} starts {{event.date}}. See you there!',
                'variables' => ['event.title', 'event.date'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'event.date' => 'tomorrow'],
            ],
            'checkin_alert' => [
                'name' => 'Check-in Alert',
                'title' => 'Checked in',
                'body' => 'You\'re checked in for {{event.title}}.',
                'variables' => ['event.title', 'ticket.code'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'ticket.code' => 'TKT-EXAMPLE'],
            ],
            'promotional_offers' => [
                'name' => 'Promotional',
                'title' => '{{event.title}}',
                'body' => '{{message}}',
                'variables' => ['event.title', 'message'],
                'sample' => ['event.title' => 'Lagos Tech Fest', 'message' => 'Early-bird tickets are live.'],
            ],
        ];
    }

    /** Sample variables for a test send of any template type. */
    public static function sampleVariables(string $type): array
    {
        $email = self::email()[$type]['sample'] ?? [];
        $push = self::push()[$type]['sample'] ?? [];

        return array_merge([
            'user.name' => 'Ada Lovelace',
            'user.email' => 'ada@example.com',
            'event.title' => 'Lagos Tech Fest',
            'event.date' => 'Sat, 20 Dec 2026',
            'event.venue' => 'Eko Hotel',
            'ticket.code' => 'TKT-EXAMPLE',
            'order.id' => 'ORD-EXAMPLE',
            'order.total' => 'NGN 15,000.00',
            'company.name' => config('app.name', 'Eventiq'),
        ], $push, $email);
    }
}
