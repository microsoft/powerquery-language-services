// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ICancellationToken } from "@microsoft/powerquery-parser";
import { IdentifierUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { NodeIdMapIterator } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { Binding, BindingScopeMap, MergedScopeMap, ScopeBindings, ScopeMapKind } from "./scopeBindings";
import { ScopeItemKind, ScopeMap, TKeyValuePairScopeItem } from "./scope";

// Build sibling descriptors once; self views reuse them rather than copying the full table.
export function createScopeBindings<KVP extends NodeIdMapIterator.TKeyValuePair, T extends TKeyValuePairScopeItem>(
    pairs: ReadonlyArray<KVP>,
    options: IdentifierUtils.GetAllowedIdentifiersOptions,
    factory: (pair: KVP) => T,
    cancellationToken: ICancellationToken | undefined,
): ScopeBindings<T> {
    const all: Map<string, T> = new Map();
    const bindingByKeyId: Map<number, Binding<T>> = new Map();
    let hasDuplicateKeys: boolean = false;

    for (const pair of pairs) {
        cancellationToken?.throwIfCancelled();

        if (pair.value === undefined) {
            continue;
        }

        const binding: Binding<T> = {
            keys: IdentifierUtils.getAllowedIdentifiers(pair.key.literal, options),
            nonRecursive: factory(pair),
            recursive: undefined,
        };

        bindingByKeyId.set(pair.key.id, binding);

        for (const key of binding.keys) {
            const previous: T | undefined = all.get(key);

            if (previous !== undefined && previous.nodeId !== binding.nonRecursive.nodeId) {
                hasDuplicateKeys = true;
            }

            all.set(key, binding.nonRecursive);
        }
    }

    return { all, bindingByKeyId, hasDuplicateKeys, cancellationToken };
}

export function scopeForSelf<T extends TKeyValuePairScopeItem>(
    state: ScopeBindings<T>,
    keyNodeId: number,
): ScopeMap<T> {
    // Excluding a duplicate's first occurrence can change insertion order, not just its value.
    if (state.hasDuplicateKeys) {
        const result: Map<string, T> = new Map();

        for (const binding of state.bindingByKeyId.values()) {
            state.cancellationToken?.throwIfCancelled();
            const isRecursive: boolean = keyNodeId === binding.nonRecursive.key.id;

            for (const key of binding.keys) {
                if (!isRecursive || key.includes("@")) {
                    result.set(key, isRecursive ? recursiveItem(binding) : binding.nonRecursive);
                }
            }
        }

        return result;
    }

    const binding: Binding<T> | undefined = state.bindingByKeyId.get(keyNodeId);

    if (binding === undefined) {
        return state.all;
    }

    const hidden: Set<string> = new Set();
    const recursive: Map<string, T> = new Map();

    // Ordinary self-references are hidden, while @ aliases must resolve recursively.
    for (const key of binding.keys) {
        if (key.includes("@")) {
            recursive.set(key, recursiveItem(binding));
        } else {
            hidden.add(key);
        }
    }

    return createBindingScopeMap(state.all, hidden, recursive);
}

function recursiveItem<T extends TKeyValuePairScopeItem>(binding: Binding<T>): T {
    if (binding.recursive === undefined) {
        binding.recursive = { ...binding.nonRecursive, isRecursive: true };
    }

    return binding.recursive;
}

export function createBindingScopeMap<T extends object>(
    base: ReadonlyMap<string, T>,
    hidden: ReadonlySet<string>,
    recursive: ReadonlyMap<string, T>,
): BindingScopeMap<T> {
    return {
        kind: ScopeMapKind.Binding,
        base,
        hidden,
        recursive,
        size: base.size - [...hidden].filter((key: string) => base.has(key)).length,
    };
}

export function mergeScopeMaps<T extends object>(parent: ScopeMap<T>, own: ScopeMap<T>): ScopeMap<T> {
    if (isEmptyScopeMap(own)) {
        return parent;
    } else if (isEmptyScopeMap(parent)) {
        return own;
    }

    return { kind: ScopeMapKind.Merged, parent, own };
}

export function scopeMapGet<T extends object>(scope: ScopeMap<T>, key: string): T | undefined {
    if (key.startsWith('#"')) {
        key = IdentifierUtils.getNormalizedIdentifier(key) ?? key;
    } else if (key.startsWith('@#"')) {
        key = `@${IdentifierUtils.getNormalizedIdentifier(key.substring(1)) ?? key.substring(1)}`;
    }

    return scopeMapGetNormalized(scope, key);
}

function scopeMapGetNormalized<T extends object>(scope: ScopeMap<T>, key: string): T | undefined {
    while (isMergedScopeMap(scope)) {
        const value: T | undefined = scopeMapGetNormalized(scope.own, key);

        if (value !== undefined) {
            return value;
        }

        scope = scope.parent;
    }

    let value: T | undefined;

    if (isBindingScopeMap(scope)) {
        value = scope.hidden.has(key) ? undefined : (scope.recursive.get(key) ?? scope.base.get(key));
    } else {
        value = scope.get(key);
    }

    // Parameters have no exclusive initializer scope. Resolve inclusive aliases at the same layer
    // without adding redundant completion labels or confusing them with recursive let/record bindings.
    if (value === undefined && key.startsWith("@")) {
        const parameter: T | undefined = scopeMapGetNormalized(scope, key.substring(1));

        if (
            parameter !== undefined &&
            "kind" in parameter &&
            (parameter.kind === ScopeItemKind.Parameter || parameter.kind === ScopeItemKind.Each)
        ) {
            return parameter;
        }
    }

    return value;
}

export function scopeMapHas<T extends object>(scope: ScopeMap<T>, key: string): boolean {
    return scopeMapGet(scope, key) !== undefined;
}

export function* scopeMapKeys<T extends object>(scope: ScopeMap<T>): MapIterator<string> {
    for (const [key] of scopeMapEntries(scope)) {
        yield key;
    }
}

export function* scopeMapEntries<T extends object>(scope: ScopeMap<T>): MapIterator<[string, T]> {
    if (isBindingScopeMap(scope)) {
        for (const [key, value] of scope.base) {
            if (!scope.hidden.has(key)) {
                yield [key, scope.recursive.get(key) ?? value];
            }
        }

        return;
    } else if (!isMergedScopeMap(scope)) {
        yield* scope.entries();

        return;
    }

    const layers: ScopeMap<T>[] = [];

    while (isMergedScopeMap(scope)) {
        layers.push(scope.own);
        scope = scope.parent;
    }

    // Materialize only for enumeration; walk parent layers iteratively to support deep scopes.
    const entries: Map<string, T> = new Map(scopeMapEntries(scope));

    for (let index: number = layers.length - 1; index >= 0; index -= 1) {
        for (const [key, value] of scopeMapEntries(layers[index])) {
            entries.set(key, value);
        }
    }

    yield* entries;
}

function isBindingScopeMap<T extends object>(scope: ScopeMap<T>): scope is BindingScopeMap<T> {
    return "kind" in scope && scope.kind === ScopeMapKind.Binding;
}

function isMergedScopeMap<T extends object>(scope: ScopeMap<T>): scope is MergedScopeMap<T> {
    return "kind" in scope && scope.kind === ScopeMapKind.Merged;
}

function isEmptyScopeMap<T extends object>(scope: ScopeMap<T>): boolean {
    // Merged scopes are only created from nonempty layers.
    return !isMergedScopeMap(scope) && scope.size === 0;
}
