// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ICancellationToken } from "@microsoft/powerquery-parser";

import { ScopeMap, TKeyValuePairScopeItem } from "./scope";

export interface Binding<T> {
    readonly key: string;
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
    readonly base: ReadonlyMap<string, T>;
    readonly ordinary: ReadonlyMap<string, T>;
    readonly self: { readonly key: string; readonly recursive: T } | undefined;
}

export interface MergedScopeMap<T extends object> {
    readonly kind: ScopeMapKind.Merged;
    readonly parent: ScopeMap<T>;
    readonly own: ScopeMap<T>;
}
