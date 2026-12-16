// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    IdentifierUtils,
    NormalizedIdentifier,
    ParsedIdentifier,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

/** Decode an M reference, returning undefined for invalid source. */
export function fromSource(source: string): NormalizedIdentifier | undefined {
    return fromParsedReference(
        IdentifierUtils.parseIdentifier(source, { context: ParsedIdentifier.IdentifierContext.Reference }),
    );
}

export function fromParsedReference(parsed: ParsedIdentifier.TParsedIdentifier): NormalizedIdentifier | undefined {
    if (parsed.context !== ParsedIdentifier.IdentifierContext.Reference) {
        return undefined;
    }

    if (parsed.kind !== ParsedIdentifier.ParsedIdentifierKind.HashReference) {
        return IdentifierUtils.getNormalizedIdentifier(parsed);
    }

    const keyword: string | undefined = IdentifierUtils.getNormalizedSourceSpelling(parsed);

    return keyword === undefined ? undefined : IdentifierUtils.fromDecodedName(keyword);
}
