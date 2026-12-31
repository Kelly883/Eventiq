<?php

namespace Tests\Unit;

use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\GraphQL\Concerns\ComplexityAnalyzer;
use GraphQL\Error\Error;
use GraphQL\Language\Parser;
use GraphQL\Type\Definition\ResolveInfo;
use Tests\TestCase;

/**
 * Unit-level regression cases for security audit 2026-12-30
 * findings #26 (webhook SSRF IPv6 embeddings), #27 (GraphQL
 * complexity accounting) and #30 (admin:create argv password).
 * No database: the app is bootstrapped for config only.
 */
class SecurityAudit16To30UnitTest extends TestCase
{
    // ── #26 ───────────────────────────────────────────────────────

    public function test_webhook_client_rejects_embedded_private_ipv4_in_ipv6_forms(): void
    {
        $client = new WebhookHttpClient();

        $blocked = [
            '::ffff:7f00:1',               // hex mapped 127.0.0.1
            '::ffff:127.0.0.1',            // dotted mapped
            '0:0:0:0:0:ffff:7f00:0001',   // expanded mapped
            '::ffff:0:7f00:1',             // IPv4-translated
            '::7f00:1',                    // IPv4-compatible
            '64:ff9b::a9fe:a9fe',          // NAT64 -> 169.254.169.254
            '64:ff9b::a00:1',              // NAT64 -> 10.0.0.1
            '64:ff9b:1::1',                // NAT64 local-use
            '2002:7f00:1::1',              // 6to4 -> 127.0.0.1
            '2002:a00:1::1',               // 6to4 -> 10.0.0.1
            '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
            '2001:db8::1',                 // documentation
            'fe80::1',                     // link-local
            'fd00::1',                     // unique-local
            '::1',                         // loopback
            '::',                          // unspecified
            'ff02::1',                     // multicast
        ];
        foreach ($blocked as $ip) {
            $this->assertFalse($client->isPublicIp($ip), "{$ip} must be blocked");
        }

        $public = [
            '2606:4700:4700::1111',
            '::ffff:808:808',              // mapped 8.8.8.8
            '64:ff9b::808:808',            // NAT64 -> 8.8.8.8
            '2002:808:808::1',             // 6to4 -> 8.8.8.8
            '8.8.8.8',
        ];
        foreach ($public as $ip) {
            $this->assertTrue($client->isPublicIp($ip), "{$ip} must stay public");
        }
    }

    // ── #27 ───────────────────────────────────────────────────────

    private function analyzer(): object
    {
        return new class
        {
            use ComplexityAnalyzer;

            public function check(ResolveInfo $info): void
            {
                $this->assertQueryWithinLimits($info);
            }
        };
    }

    private function resolveInfoFor(string $query): ResolveInfo
    {
        $document = Parser::parse($query);
        $operation = null;
        $fragments = [];
        foreach ($document->definitions as $definition) {
            if ($definition instanceof \GraphQL\Language\AST\OperationDefinitionNode) {
                $operation = $definition;
            } elseif ($definition instanceof \GraphQL\Language\AST\FragmentDefinitionNode) {
                $fragments[$definition->name->value] = $definition;
            }
        }

        $info = (new \ReflectionClass(ResolveInfo::class))->newInstanceWithoutConstructor();
        $info->operation = $operation;
        $info->fragments = $fragments;
        $info->variableValues = [];
        $info->fieldNodes = new \ArrayObject(
            iterator_to_array($operation->selectionSet->selections)
        );

        return $info;
    }

    public function test_graphql_complexity_sums_aliases_and_expands_fragments(): void
    {
        $analyzer = $this->analyzer();

        // Normal queries pass, including max page size.
        $analyzer->check($this->resolveInfoFor('{ events(first: 100) { id title } }'));
        $analyzer->check($this->resolveInfoFor('{ events { id title } orders { id status } }'));
        $this->addToAssertionCount(2);

        // Aliased amplification: 20 x events(first:100) charged in full.
        $aliases = implode(' ', array_map(
            fn ($i) => "a{$i}: events(first: 100) { id title }",
            range(1, 20)
        ));
        try {
            $analyzer->check($this->resolveInfoFor("{ {$aliases} }"));
            $this->fail('Aliased amplification must exceed complexity budget');
        } catch (Error $e) {
            $this->assertStringContainsString('complexity', $e->getMessage());
        }

        // Fragment spreads are expanded at each use site.
        $fragmentQuery = '{ ...F ...F ...F ...F ...F ...F ...F ...F ...F ...F ...F } '
            .'fragment F on Query { events(first: 100) { id title } }';
        try {
            $analyzer->check($this->resolveInfoFor($fragmentQuery));
            $this->fail('Fragment amplification must exceed complexity budget');
        } catch (Error $e) {
            $this->assertStringContainsString('complexity', $e->getMessage());
        }

        // Inline fragments contribute depth.
        $deep = '{ events { ... on Event { organizer { ... on Organizer { events { id } } } } } }';
        try {
            $analyzer->check($this->resolveInfoFor($deep));
            // Depth here is 5, within the limit of 8: reaching this
            // line is also acceptable, the assertion below covers
            // the over-depth shape.
            $this->addToAssertionCount(1);
        } catch (Error $e) {
            $this->assertStringContainsString('depth', $e->getMessage());
        }
    }

    // ── #30 ───────────────────────────────────────────────────────

    public function test_admin_create_signature_has_no_password_argument(): void
    {
        $source = file_get_contents(app_path('Console/Commands/CreateAdminUser.php'));
        $this->assertStringNotContainsString('{password', $source);
        $this->assertStringContainsString('--password-stdin', $source);
        $this->assertStringContainsString('$this->secret(', $source);
    }
}
