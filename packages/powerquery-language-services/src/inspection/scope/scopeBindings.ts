// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ICancellationToken } from "@microsoft/powerquery-parser";
import { NormalizedIdentifier } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

import { ScopeMap, TKeyValuePairScopeItem } from "./scope";

export interface Binding<T> {
    readonly key: NormalizedIdentifier;
    readonly nonRecursive: T;
    recursive: T | undefined;
}

export interface ScopeBindings<T extends TKeyValuePairScopeItem> {
    readonly all: BindingScopeMap<T>;
    readonly bindingByKeyId: ReadonlyMap<number, Binding<T>>;
    readonly hasDuplicateKeys: boolean;
    readonly cancellationToken: ICancellationToken | undefined;
}

export enum ScopeMapKind {
    Binding = "Binding",
    Merged = "Merged",
}

export interface BindingScopeMap<T extends object> {
    readonly kind: ScopeMapKind.Binding;
    readonly base: ReadonlyMap<NormalizedIdentifier, T>;
    readonly ordinary: ReadonlyMap<NormalizedIdentifier, T>;
    readonly self: { readonly key: NormalizedIdentifier; readonly recursive: T } | undefined;
}

export interface MergedScopeMap<T extends object> {
    readonly kind: ScopeMapKind.Merged;
    readonly parent: ScopeMap<T>;
    readonly own: ScopeMap<T>;
}
