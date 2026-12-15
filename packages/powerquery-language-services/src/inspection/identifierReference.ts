// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    Ast,
    AstUtils,
    IdentifierUtils,
    NormalizedIdentifier,
    ParsedIdentifier,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

import { NodeScope, TScopeItem } from "./scope/scope";
import { LibraryKeyUtils } from "../library";
import { scopeMapGetKey } from "./scope/scopeBindingsUtils";

export interface IdentifierReference {
    readonly sourceSpelling: string;
    readonly isInclusive: boolean;
    readonly scopeKey: NormalizedIdentifier | undefined;
    readonly libraryKey: NormalizedIdentifier | undefined;
}

export function identifierReference(node: Ast.Identifier | Ast.IdentifierExpression): IdentifierReference {
    const parsed: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(
        AstUtils.getIdentifierLiteral(node),
        {
            context: ParsedIdentifier.IdentifierContext.Reference,
        },
    );

    const libraryKey: NormalizedIdentifier | undefined = LibraryKeyUtils.fromParsedReference(parsed);

    return {
        sourceSpelling: parsed.sourceSpelling,
        isInclusive: parsed.isInclusive,
        // Bare hash intrinsics have host keys but cannot bind to local declarations.
        scopeKey: parsed.kind === ParsedIdentifier.ParsedIdentifierKind.HashReference ? undefined : libraryKey,
        libraryKey,
    };
}

export function referenceScopeItem(
    scope: NodeScope | undefined,
    reference: IdentifierReference,
): TScopeItem | undefined {
    return scope === undefined || reference.scopeKey === undefined
        ? undefined
        : scopeMapGetKey(scope.scopeItemByKey, reference.scopeKey, reference.isInclusive);
}
