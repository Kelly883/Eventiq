<?php

namespace App\Console\Commands;

use App\Support\ObjectStorage;
use Illuminate\Console\Command;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Audit 2026-12-30 #3 legacy path.
 *
 * New compliance reports go to the private bucket under unguessable
 * names, but reports generated before that fix still sit in the
 * public-upload bucket (or local/public disk) under predictable
 * compliance-reports/{id}-{code}-{timestamp}.csv names, and the
 * download path now reads only the private disk — so they are both
 * exposed and unreachable. This command closes that gap:
 *
 *   php artisan compliance:migrate-legacy-reports                  (report)
 *   php artisan compliance:migrate-legacy-reports --apply          (move+scrub)
 *   php artisan compliance:migrate-legacy-reports --apply --scrub-orphans
 *
 * --apply copies each referenced legacy object to the private disk
 * under a NEW random name, verifies the byte size, repoints
 * result_location, then deletes the legacy (public) copy. Objects
 * already on the private disk only have any lingering public copy
 * deleted. --scrub-orphans additionally deletes unreferenced
 * objects under compliance-reports/ on the legacy disks. Rows
 * whose file exists nowhere are reported and left untouched.
 * Refuses to run when public object storage is configured but the
 * private bucket is not (set AWS_PRIVATE_BUCKET first).
 */
class MigrateLegacyComplianceReports extends Command
{
    protected $signature = 'compliance:migrate-legacy-reports
        {--apply : Move legacy reports to the private disk and delete public copies (default: report only)}
        {--scrub-orphans : With --apply, also delete unreferenced compliance-reports/ objects on legacy disks}';

    protected $description = 'Migrate/scrub pre-fix compliance reports from the public bucket to the private bucket (audit #3).';

    public function handle(): int
    {
        $apply = (bool) $this->option('apply');
        if ((bool) $this->option('scrub-orphans') && ! $apply) {
            $this->error('--scrub-orphans requires --apply.');

            return self::FAILURE;
        }
        if (! Schema::hasTable('compliance_report_generations')) {
            $this->error('compliance_report_generations table does not exist.');

            return self::FAILURE;
        }
        if (ObjectStorage::configured() && ! ObjectStorage::privateConfigured()) {
            $this->error('Private object storage is not configured: set AWS_PRIVATE_BUCKET to a '
                .'separate bucket with no public access before migrating legacy reports.');

            return self::FAILURE;
        }

        $private = ObjectStorage::privateDisk();
        $legacy = $this->legacyDisks($private);
        $rows = DB::table('compliance_report_generations')
            ->whereNotNull('result_location')->where('result_location', '!=', '')
            ->get(['id', 'report_code', 'result_location']);

        $moved = $scrubbed = $alreadyPrivate = $missing = 0;
        foreach ($rows as $row) {
            $path = (string) $row->result_location;
            $legacyHits = array_filter($legacy, fn (Filesystem $disk) => $disk->exists($path));
            if ($private->exists($path)) {
                $alreadyPrivate++;
                if ($legacyHits) {
                    $this->line("generation {$row->id}: on private disk, public copy still present");
                    if ($apply) {
                        foreach ($legacyHits as $disk) {
                            $disk->delete($path);
                        }
                        $scrubbed++;
                    }
                }
                continue;
            }
            if (! $legacyHits) {
                $missing++;
                $this->warn("generation {$row->id}: file found on neither private nor legacy disks ({$path})");
                continue;
            }
            $this->line("generation {$row->id}: legacy-only report to migrate ({$path})");
            if (! $apply) {
                continue;
            }
            $source = reset($legacyHits);
            $newPath = 'compliance-reports/'.$row->id.'-'.$row->report_code.'-'
                .now()->format('YmdHis').'-'.Str::random(32).'.csv';
            $stream = $source->readStream($path);
            if ($stream === false || $stream === null) {
                $this->error("generation {$row->id}: could not read legacy object; left untouched.");
                continue;
            }
            try {
                $private->writeStream($newPath, $stream);
            } finally {
                if (is_resource($stream)) {
                    fclose($stream);
                }
            }
            if (! $private->exists($newPath) || $private->size($newPath) !== $source->size($path)) {
                $private->delete($newPath);
                $this->error("generation {$row->id}: copy verification failed; legacy copy kept.");
                continue;
            }
            DB::table('compliance_report_generations')->where('id', $row->id)
                ->update(['result_location' => $newPath, 'updated_at' => now()]);
            foreach ($legacyHits as $disk) {
                $disk->delete($path);
            }
            $moved++;
        }

        $orphans = $this->orphans($legacy, $rows->pluck('result_location')->all());
        foreach ($orphans as [$diskName, $object]) {
            $this->line("orphan on {$diskName}: {$object}");
            if ($apply && (bool) $this->option('scrub-orphans')) {
                Storage::disk($diskName)->delete($object);
            }
        }

        $this->info("referenced={$rows->count()} already_private={$alreadyPrivate} "
            ."moved={$moved} public_copies_scrubbed={$scrubbed} missing={$missing} orphans=".count($orphans)
            .($apply ? '' : ' (dry run: nothing written)'));

        return self::SUCCESS;
    }

    /**
     * Disks the pre-fix privateDisk() could have written to, minus
     * whichever disk is the private disk today.
     *
     * @return array<string,Filesystem>
     */
    private function legacyDisks(Filesystem $private): array
    {
        $names = ObjectStorage::configured() ? ['s3', 'public', 'local'] : ['public', 'local'];
        $disks = [];
        foreach ($names as $name) {
            $disk = Storage::disk($name);
            if ($disk !== $private) {
                $disks[$name] = $disk;
            }
        }

        return $disks;
    }

    /**
     * @param  array<string,Filesystem>  $legacy
     * @param  array<int,string>  $referenced
     * @return array<int,array{0:string,1:string}>
     */
    private function orphans(array $legacy, array $referenced): array
    {
        $orphans = [];
        foreach ($legacy as $name => $disk) {
            try {
                $objects = $disk->files('compliance-reports');
            } catch (\Throwable) {
                continue;
            }
            foreach ($objects as $object) {
                if (! in_array($object, $referenced, true)) {
                    $orphans[] = [$name, $object];
                }
            }
        }

        return $orphans;
    }
}
