// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

declare const normalizedIdentifierBrand: unique symbol;

/** Decoded, case-sensitive identity, distinct from an M source spelling. */
export type NormalizedIdentifier = string & { readonly [normalizedIdentifierBrand]: true };

export enum IdentifierContext {
    FieldName = "FieldName",
    FieldSpecification = "FieldSpecification",
    LetBinding = "LetBinding",
    Parameter = "Parameter",
    Reference = "Reference",
    SectionMember = "SectionMember",
}

export enum ParsedIdentifierKind {
    Generalized = "Generalized",
    HashReference = "HashReference",
    Invalid = "Invalid",
    Quoted = "Quoted",
    Regular = "Regular",
}

export interface ParseIdentifierOptions {
    readonly context: IdentifierContext;
}

export interface ParsedIdentifierBase extends ParseIdentifierOptions {
    readonly sourceSpelling: string;
    readonly identifierSpelling: string;
    readonly isInclusive: boolean;
}

export type TParsedIdentifier = ParsedIdentifierBase &
    (
        | { readonly kind: ParsedIdentifierKind.Regular; readonly isQuoted: false }
        | { readonly kind: ParsedIdentifierKind.Generalized; readonly isQuoted: false }
        | { readonly kind: ParsedIdentifierKind.Quoted; readonly isQuoted: true; readonly bodySpelling: string }
        | { readonly kind: ParsedIdentifierKind.HashReference; readonly isQuoted: false }
        | { readonly kind: ParsedIdentifierKind.Invalid; readonly isQuoted: boolean; readonly reason: string }
    );
