import {
  GraphQLError,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionSetNode,
  type ValidationRule,
} from "graphql";

export const DEFAULT_MAX_DEPTH = 6;
export const DEFAULT_MAX_ALIASES = 20;

/**
 * GraphQL validation rule that blocks deeply nested queries before execution
 * (prevents DoS like `lot { similar { similar { ... } } }`).
 */
export function depthLimitRule(maxDepth = DEFAULT_MAX_DEPTH): ValidationRule {
  return (context) => {
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const def of context.getDocument().definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments.set(def.name.value, def);
      }
    }

    function measure(
      selectionSet: SelectionSetNode | undefined,
      depth: number,
      visited: Set<string>
    ): number {
      if (!selectionSet) return depth;
      let max = depth;
      for (const sel of selectionSet.selections) {
        if (sel.kind === Kind.FIELD) {
          if (sel.name.value.startsWith("__")) continue;
          const next = sel.selectionSet
            ? measure(sel.selectionSet, depth + 1, visited)
            : depth + 1;
          if (next > max) max = next;
        } else if (sel.kind === Kind.INLINE_FRAGMENT) {
          const next = measure(sel.selectionSet, depth, visited);
          if (next > max) max = next;
        } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
          const name = sel.name.value;
          if (visited.has(name)) continue;
          const frag = fragments.get(name);
          if (frag) {
            const nextVisited = new Set(visited);
            nextVisited.add(name);
            const next = measure(frag.selectionSet, depth, nextVisited);
            if (next > max) max = next;
          }
        }
      }
      return max;
    }

    return {
      OperationDefinition(node) {
        const depth = measure(node.selectionSet, 0, new Set());
        if (depth > maxDepth) {
          context.reportError(
            new GraphQLError(
              `Query depth ${depth} exceeds maximum allowed depth of ${maxDepth}.`,
              {
                nodes: [node],
                extensions: { code: "QUERY_TOO_DEEP", depth, maxDepth },
              }
            )
          );
        }
      },
    };
  };
}

/**
 * GraphQL validation rule that caps field aliases per operation
 * (prevents alias-batching bypasses of per-request rate limits).
 */
export function aliasLimitRule(maxAliases = DEFAULT_MAX_ALIASES): ValidationRule {
  return (context) => {
    let count = 0;
    return {
      Field(node: FieldNode) {
        if (node.alias) {
          count += 1;
          if (count === maxAliases + 1) {
            context.reportError(
              new GraphQLError(
                `Query exceeds maximum allowed aliases (${maxAliases}).`,
                {
                  nodes: [node],
                  extensions: { code: "TOO_MANY_ALIASES", maxAliases },
                }
              )
            );
          }
        }
      },
    };
  };
}
