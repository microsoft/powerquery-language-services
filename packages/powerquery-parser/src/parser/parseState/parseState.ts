// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ICancellationToken, MaxDepthThreshold } from "../../common";
import { Disambiguation } from "../disambiguation";
import { LexerSnapshot } from "../../lexer";
import { ParseBehavior } from "../parseBehavior";
import { ParseContext } from "..";
import { Token } from "../../language";
import { TraceManager } from "../../common/trace";

export interface ParseState {
    readonly cancellationToken: ICancellationToken | undefined;
    readonly disambiguationBehavior: Disambiguation.DismabiguationBehavior;
    readonly lexerSnapshot: LexerSnapshot;
    readonly locale: string;
    readonly maxDepthThreshold?: MaxDepthThreshold;
    readonly parseBehavior: ParseBehavior;
    readonly traceManager: TraceManager;
    contextState: ParseContext.State;
    currentContextNode: ParseContext.TNode | undefined;
    currentToken: Token.Token | undefined;
    currentTokenKind: Token.TokenKind | undefined;
    disambiguationDepth?: number;
    tokenIndex: number;
}
