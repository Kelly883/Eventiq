<?php

namespace App\GraphQL\Concerns;

use GraphQL\Error\Error;
use GraphQL\Language\AST\FieldNode;
use GraphQL\Language\AST\FragmentSpreadNode;
use GraphQL\Language\AST\InlineFragmentNode;
use GraphQL\Language\AST\IntValueNode;
use GraphQL\Language\AST\Node;
use GraphQL\Language\AST\SelectionSetNode;
use GraphQL\Language\AST\VariableNode;
use GraphQL\Type\Definition\ResolveInfo;

/**
 * Whole-operation GraphQL depth/complexity accounting
 * (audit 2026-12-30 #27).
 *
 * The previous version measured only fieldNodes[0] and recursed
 * only into FieldNode selections, so:
 *  - aliased repetitions of a list field (a: orders(first:100){…}
 *    b: orders(first:100){…} …) were never summed — each alias
 *    resolver saw only its own field;
 *  - selections wrapped in inline fragments or fragment spreads
 *    were invisible to both depth and complexity;
 *  - the requested list size (`first`, up to the BoundedPagination
 *    maximum) carried no weight.
 * One request could therefore force many bounded-but-multiplied
 * list resolutions far beyond the intended budget.
 *
 * Now every root resolver computes the cost of the WHOLE
 * operation (all aliases, fragments expanded at each use site),
 * so the first resolver to run rejects an over-budget document
 * and every other alias resolver rejects it identically before
 * touching the database. List fields are weighted by their
 * requested page size relative to the default page size
 * (first=100 at the default 25 weighs 4x its subtree), so normal
 * single queries keep working while alias amplification is
 * charged for the rows it asks the server to build.
 *
 * Accounting is budget-capped: traversal aborts as soon as the
 * running total exceeds the maximum, so adversarial fragment
 * nesting cannot make the check itself expensive. Fragment
 * cycles (invalid GraphQL, rejected by validation before
 * execution) are additionally guarded by a visited stack.
 * @skip/@include directives are counted conservatively (as if
 * included).
 */
trait ComplexityAnalyzer
{
    protected function assertQueryWithinLimits(ResolveInfo $resolveInfo): void
    {
        $maxDepth = (int) config('graphql.security.query_max_depth', 8);
        $maxComplexity = (int) config('graphql.security.query_max_complexity', 120);

        $selectionSet = $resolveInfo->operation->selectionSet ?? null;
        if ($selectionSet === null) {
            // Fall back to this field's nodes if the operation is
            // unavailable (defensive; webonyx always sets it).
            $depth = 0;
            $complexity = 0;
            foreach ($resolveInfo->fieldNodes as $node) {
                $depth = max($depth, $this->selectionDepth($node->selectionSet, $resolveInfo, []));
                $complexity += $this->fieldComplexity($node, $resolveInfo, [], $maxComplexity);
            }
        } else {
            $depth = $this->selectionDepth($selectionSet, $resolveInfo, []);
            $complexity = $this->selectionComplexity($selectionSet, $resolveInfo, [], $maxComplexity);
        }

        if ($depth > $maxDepth) {
            throw new Error("GraphQL query depth ({$depth}) exceeds maximum allowed depth ({$maxDepth}).");
        }
        if ($complexity > $maxComplexity) {
            throw new Error("GraphQL query complexity ({$complexity}) exceeds maximum allowed complexity ({$maxComplexity}).");
        }
    }

    /** @param array<int, string> $fragmentStack */
    private function selectionDepth(?SelectionSetNode $selectionSet, ResolveInfo $info, array $fragmentStack): int
    {
        if ($selectionSet === null) {
            return 0;
        }
        $max = 0;
        foreach ($selectionSet->selections as $selection) {
            $max = max($max, $this->nodeDepth($selection, $info, $fragmentStack));
        }

        return $max;
    }

    /** @param array<int, string> $fragmentStack */
    private function nodeDepth(Node $node, ResolveInfo $info, array $fragmentStack): int
    {
        if ($node instanceof FieldNode) {
            return 1 + $this->selectionDepth($node->selectionSet, $info, $fragmentStack);
        }
        if ($node instanceof InlineFragmentNode) {
            return $this->selectionDepth($node->selectionSet, $info, $fragmentStack);
        }
        if ($node instanceof FragmentSpreadNode) {
            $name = $node->name->value;
            if (in_array($name, $fragmentStack, true) || ! isset($info->fragments[$name])) {
                return 0;
            }

            return $this->selectionDepth(
                $info->fragments[$name]->selectionSet,
                $info,
                [...$fragmentStack, $name]
            );
        }

        return 0;
    }

    /** @param array<int, string> $fragmentStack */
    private function selectionComplexity(
        ?SelectionSetNode $selectionSet,
        ResolveInfo $info,
        array $fragmentStack,
        int $budget
    ): int {
        if ($selectionSet === null) {
            return 0;
        }
        $total = 0;
        foreach ($selectionSet->selections as $selection) {
            $total += $this->nodeComplexity($selection, $info, $fragmentStack, $budget - $total);
            if ($total > $budget) {
                // Early abort: the exact overage does not matter,
                // and capping here bounds adversarial expansion.
                return $total;
            }
        }

        return $total;
    }

    /** @param array<int, string> $fragmentStack */
    private function nodeComplexity(Node $node, ResolveInfo $info, array $fragmentStack, int $budget): int
    {
        if ($node instanceof FieldNode) {
            return $this->fieldComplexity($node, $info, $fragmentStack, $budget);
        }
        if ($node instanceof InlineFragmentNode) {
            return $this->selectionComplexity($node->selectionSet, $info, $fragmentStack, $budget);
        }
        if ($node instanceof FragmentSpreadNode) {
            $name = $node->name->value;
            if (in_array($name, $fragmentStack, true) || ! isset($info->fragments[$name])) {
                return 0;
            }

            return $this->selectionComplexity(
                $info->fragments[$name]->selectionSet,
                $info,
                [...$fragmentStack, $name],
                $budget
            );
        }

        return 0;
    }

    /** @param array<int, string> $fragmentStack */
    private function fieldComplexity(FieldNode $node, ResolveInfo $info, array $fragmentStack, int $budget): int
    {
        $multiplier = $this->listMultiplier($node, $info);
        $children = $this->selectionComplexity(
            $node->selectionSet,
            $info,
            $fragmentStack,
            $budget
        );

        return $multiplier * (1 + $children);
    }

    /**
     * Weight of a list field by requested page size: `first`
     * relative to the default page size, clamped to the
     * BoundedPagination maximum. Fields without a `first`
     * argument weigh 1. The root list queries default to the
     * default page size, so they weigh 1 when `first` is omitted.
     */
    private function listMultiplier(FieldNode $node, ResolveInfo $info): int
    {
        $first = null;
        foreach ($node->arguments as $argument) {
            if ($argument->name->value !== 'first') {
                continue;
            }
            $value = $argument->value;
            if ($value instanceof IntValueNode) {
                $first = (int) $value->value;
            } elseif ($value instanceof VariableNode) {
                $variable = $info->variableValues[$value->name->value] ?? null;
                $first = is_numeric($variable) ? (int) $variable : null;
            }
            break;
        }
        if ($first === null) {
            return 1;
        }

        $max = max(1, (int) config('graphql.pagination.max_page_size', 100));
        $default = max(1, min($max, (int) config('graphql.pagination.default_page_size', 25)));
        $clamped = max(1, min($max, $first));

        return max(1, (int) ceil($clamped / $default));
    }
}
