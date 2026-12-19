<?php

namespace App\Features\admin\Controllers;

use Illuminate\Http\Request;

/**
 * Legacy duplicate of AdminTicketController::purge. Delegates so
 * there is exactly one purge path (maker-checker, anonymized
 * audit) and the old single-admin PII-copying implementation
 * cannot be reached by re-registering this controller.
 */
class TicketPurgeController extends AdminTicketController
{
    public function purge(Request $request, string $id): \Illuminate\Http\JsonResponse
    {
        return parent::purge($request, $id);
    }
}
