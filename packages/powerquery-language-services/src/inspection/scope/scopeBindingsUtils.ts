// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    IdentifierUtils,
    NormalizedIdentifier,
    ParsedIdentifier,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { ICancellationToken } from "@microsoft/powerquery-parser";
import { NodeIdMapIterator } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { Binding, BindingScopeMap, MergedScopeMap, ScopeBindings, ScopeMapKind } from "./scopeBindings";
import { ScopeMap, TKeyValuePairScopeItem } from "./scope";

export function bindingScope<T extends object>(base: ReadonlyMap<NormalizedIdentifier, T>): BindingScopeMap<T> {
    return { kind: ScopeMapKind.Binding, base, ordinary: base, self: undefined };
}

export function createScopeBindings<KVP extends NodeIdMapIterator.TKeyValuePair, T extends TKeyValuePairScopeItem>(
    pairs: ReadonlyArray<KVP>,
    factory: (pair: KVP) => T,
    cancellationToken: ICancellationToken | undefined,
): ScopeBindings<T> {
    const base: Map<NormalizedIdentifier, T> = new Map();
    const bindingByKeyId: Map<number, Binding<T>> = new Map();
    let hasDuplicateKeys: boolean = false;

    for (const pair of pairs) {
        cancellationToken?.throwIfCancelled();

        const key: NormalizedIdentifier | undefined = IdentifierUtils.getNormalizedIdentifier(pair.parsedKey);

        if (pair.value === undefined || key === undefined) {
            continue;
        }

        const nonRecursive: T = factory(pair);
        hasDuplicateKeys ||= base.has(key);
        base.set(key, nonRecursive);
        bindingByKeyId.set(pair.key.id, { key, nonRecursive, recursive: undefined });
    }

    return {
        all: bindingScope(base),
        bindingByKeyId,
        hasDuplicateKeys,
        cancellationToken,
    };
}

export function scopeForSelf<T extends TKeyValuePairScopeItem>(
    state: ScopeBindings<T>,
    keyNodeId: number,
): ScopeMap<T> {
    const binding: Binding<T> | undefined = state.bindingByKeyId.get(keyNodeId);

    if (binding === undefined) {
        return state.all;
    }

    const base: ReadonlyMap<NormalizedIdentifier, T> = state.all.base;
    let ordinary: ReadonlyMap<NormalizedIdentifier, T> = base;

    // With duplicate declarations, excluding self can expose another sibling with the same name.
    if (state.hasDuplicateKeys) {
        const remaining: Map<NormalizedIdentifier, T> = new Map();

        for (const [nodeId, entry] of state.bindingByKeyId) {
            state.cancellationToken?.throwIfCancelled();

            if (nodeId !== keyNodeId) {
                remaining.set(entry.key, entry.nonRecursive);
            }
        }

        ordinary = remaining;
    }

    let recursive: T | undefined;

    if (base.get(binding.key) === binding.nonRecursive) {
        binding.recursive ??= { ...binding.nonRecursive, isRecursive: true };
        recursive = binding.recursive;
    }

    return {
        kind: ScopeMapKind.Binding,
        base,
        ordinary,
        self: recursive === undefined ? undefined : { key: binding.key, recursive },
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

export function scopeMapGet<T extends object>(scope: ScopeMap<T>, spelling: string): T | undefined {
    return scopeMapGetIdentifier(
        scope,
        IdentifierUtils.parseIdentifier(spelling, { context: ParsedIdentifier.IdentifierContext.Reference }),
    );
}

export function scopeMapGetIdentifier<T extends object>(
    scope: ScopeMap<T>,
    parsed: ParsedIdentifier.TParsedIdentifier,
): T | undefined {
    const key: NormalizedIdentifier | undefined = IdentifierUtils.getNormalizedIdentifier(parsed);

    return key === undefined ? undefined : scopeMapGetKey(scope, key, parsed.isInclusive);
}

export function scopeMapGetKey<T extends object>(
    scope: ScopeMap<T>,
    key: NormalizedIdentifier,
    inclusive: boolean = false,
): T | undefined {
    while (isMergedScopeMap(scope)) {
        const value: T | undefined = scopeMapGetKey(scope.own, key, inclusive);

        if (value !== undefined) {
            return value;
        }

        scope = scope.parent;
    }

    if (isBindingScopeMap(scope)) {
        if (inclusive) {
            return scope.self?.key === key ? scope.self.recursive : scope.base.get(key);
        }

        return scope.ordinary === scope.base && scope.self?.key === key ? undefined : scope.ordinary.get(key);
    }

    return inclusive ? undefined : scope.get(key);
}

export function scopeMapHas<T extends object>(scope: ScopeMap<T>, spelling: string): boolean {
    return scopeMapGet(scope, spelling) !== undefined;
}

export function* scopeMapKeys<T extends object>(
    scope: ScopeMap<T>,
    inclusive: boolean = false,
): MapIterator<NormalizedIdentifier> {
    for (const [key] of scopeMapEntries(scope, inclusive)) {
        yield key;
    }
}

export function* scopeMapEntries<T extends object>(
    scope: ScopeMap<T>,
    inclusive: boolean = false,
): MapIterator<[NormalizedIdentifier, T]> {
    if (isBindingScopeMap(scope)) {
        for (const key of (inclusive ? scope.base : scope.ordinary).keys()) {
            const value: T | undefined = scopeMapGetKey(scope, key, inclusive);

            if (value !== undefined) {
                yield [key, value];
            }
        }

        return;
    } else if (!isMergedScopeMap(scope)) {
        if (!inclusive) {
            yield* scope.entries();
        }

        return;
    }

    const layers: ScopeMap<T>[] = [];

    while (isMergedScopeMap(scope)) {
        layers.push(scope.own);
        scope = scope.parent;
    }

    const entries: Map<NormalizedIdentifier, T> = new Map(scopeMapEntries(scope, inclusive));

    for (let index: number = layers.length - 1; index >= 0; index -= 1) {
        for (const [key, value] of scopeMapEntries(layers[index], inclusive)) {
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
    if (isMergedScopeMap(scope)) {
        return false;
    }

    return (isBindingScopeMap(scope) ? scope.base : scope).size === 0;
}
