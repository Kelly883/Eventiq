<?php
namespace Tests\Feature;
use App\Models\Event; use App\Models\Organizer; use App\Models\TicketTier; use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase; use Tests\TestCase;
class PublishedEventEditAutocommitTest extends TestCase {
 use RefreshDatabase;
 public function test_published_event_price_and_time_edit_saves(): void {
  $u=User::factory()->create(['role'=>'organizer']); $o=Organizer::factory()->create(['user_id'=>$u->id]);
  $e=Event::factory()->create(['organizer_id'=>$o->id,'status'=>'published','start_datetime'=>now()->addDays(30)->setTime(18,0),'end_datetime'=>now()->addDays(30)->setTime(23,0)]);
  $t=TicketTier::factory()->create(['event_id'=>$e->id,'name'=>'Regular','price'=>35,'quantity'=>200,'currency'=>'NGN','status'=>'published','is_active'=>true]);
  $tok=$u->createToken('t')->plainTextToken;
  $this->withHeader('Authorization','Bearer '.$tok)->patchJson("/api/organizer/events/{$e->id}",[
    'start_datetime'=>now()->addDays(31)->setTime(19,0)->toISOString(),
    'end_datetime'=>now()->addDays(31)->setTime(23,0)->toISOString(),
  ])->assertOk();
  $this->withHeader('Authorization','Bearer '.$tok)->patchJson("/api/organizer/events/{$e->id}/ticketing",[
    'ticketTiers'=>[['id'=>$t->id,'name'=>'Regular','price'=>35000,'quantity'=>200]],
  ])->assertOk();
  $this->assertEquals(35000,(float)$t->fresh()->price);
  $this->assertEquals('published',$e->fresh()->status);
 }
 public function test_edit_paths_have_no_explicit_transaction_or_row_lock(): void {
  foreach([
   app_path('Http/Controllers/Organizer/EventController.php'),
   app_path('Features/Ticketing/Controllers/EventTicketingController.php'),
   app_path('Features/Ticketing/Services/TicketTierService.php'),
  ] as $f){ $s=file_get_contents($f);
   // store() autocommit compensation may reference transactionLevel; update/destroy/sync must not open one
   $this->assertStringNotContainsString('DB::transaction(function',$s,$f);
   $this->assertStringNotContainsString('lockForUpdate',$s,$f);
   $this->assertStringNotContainsString('SET LOCAL lock_timeout',$s,$f);
  }
 }
}
