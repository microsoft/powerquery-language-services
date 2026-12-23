// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as NaiveParseSteps from "./naiveParseSteps";
import { Ast, Token } from "../../language";
import { Disambiguation, DisambiguationUtils } from "../disambiguation";
import { ParseState, ParseStateUtils } from "../parseState";
import { Assert } from "../../common";
import { Parser } from "../parser";
import { Trace } from "../../common/trace";

// Dispatch directly when the current token identifies the expression, e.g. `{` starts a list.
export async function readUnaryExpression(
    state: ParseState,
    parser: Parser,
    correlationId: number | undefined,
): Promise<Ast.TUnaryExpression> {
    // Preserve the original trace category for both combinatorial parsers.
    const trace: Trace = state.traceManager.entry("CombinatorialParseV2", readUnaryExpression.name, correlationId);

    state.cancellationToken?.throwIfCancelled();

    let primaryExpression: Ast.TPrimaryExpression | undefined;

    switch (state.currentTokenKind) {
        // PrimaryExpression
        case Token.TokenKind.AtSign:
        case Token.TokenKind.Identifier:
            primaryExpression = NaiveParseSteps.readIdentifierExpression(state, parser, trace.id);
            break;

        case Token.TokenKind.LeftParenthesis:
            primaryExpression = await NaiveParseSteps.readParenthesizedExpression(state, parser, trace.id);
            break;

        case Token.TokenKind.LeftBracket:
            primaryExpression = await DisambiguationUtils.readAmbiguousBracket(
                state,
                parser,
                [
                    Disambiguation.BracketDisambiguation.RecordExpression,
                    Disambiguation.BracketDisambiguation.FieldSelection,
                    Disambiguation.BracketDisambiguation.FieldProjection,
                ],
                trace.id,
            );

            break;

        case Token.TokenKind.LeftBrace:
            primaryExpression = await NaiveParseSteps.readListExpression(state, parser, trace.id);
            break;

        case Token.TokenKind.Ellipsis:
            primaryExpression = NaiveParseSteps.readNotImplementedExpression(state, parser, trace.id);
            break;

        // LiteralExpression
        case Token.TokenKind.HexLiteral:
        case Token.TokenKind.KeywordFalse:
        case Token.TokenKind.KeywordTrue:
        case Token.TokenKind.NumericLiteral:
        case Token.TokenKind.NullLiteral:
        case Token.TokenKind.TextLiteral:
            trace.exit();

            return NaiveParseSteps.readLiteralExpression(state, parser, trace.id);

        // TypeExpression
        case Token.TokenKind.KeywordType:
            trace.exit();

            return NaiveParseSteps.readTypeExpression(state, parser, trace.id);

        case Token.TokenKind.KeywordHashSections:
        case Token.TokenKind.KeywordHashShared:
        case Token.TokenKind.KeywordHashBinary:
        case Token.TokenKind.KeywordHashDate:
        case Token.TokenKind.KeywordHashDateTime:
        case Token.TokenKind.KeywordHashDateTimeZone:
        case Token.TokenKind.KeywordHashDuration:
        case Token.TokenKind.KeywordHashTable:
        case Token.TokenKind.KeywordHashTime:
            primaryExpression = parser.readKeyword(state, parser, trace.id);
            break;

        // Let NaiveParseSteps throw an error.
        case Token.TokenKind.Ampersand:
        case Token.TokenKind.Asterisk:
        case Token.TokenKind.Bang:
        case Token.TokenKind.Comma:
        case Token.TokenKind.Division:
        case Token.TokenKind.DotDot:
        case Token.TokenKind.Equal:
        case Token.TokenKind.FatArrow:
        case Token.TokenKind.GreaterThan:
        case Token.TokenKind.GreaterThanEqualTo:
        case Token.TokenKind.KeywordAnd:
        case Token.TokenKind.KeywordAs:
        case Token.TokenKind.KeywordEach:
        case Token.TokenKind.KeywordElse:
        case Token.TokenKind.KeywordError:
        case Token.TokenKind.KeywordHashInfinity:
        case Token.TokenKind.KeywordHashNan:
        case Token.TokenKind.KeywordIf:
        case Token.TokenKind.KeywordIn:
        case Token.TokenKind.KeywordIs:
        case Token.TokenKind.KeywordLet:
        case Token.TokenKind.KeywordMeta:
        case Token.TokenKind.KeywordNot:
        case Token.TokenKind.KeywordOr:
        case Token.TokenKind.KeywordOtherwise:
        case Token.TokenKind.KeywordSection:
        case Token.TokenKind.KeywordShared:
        case Token.TokenKind.KeywordThen:
        case Token.TokenKind.KeywordTry:
        case Token.TokenKind.LessThan:
        case Token.TokenKind.LessThanEqualTo:
        case Token.TokenKind.Minus:
        case Token.TokenKind.NotEqual:
        case Token.TokenKind.NullCoalescingOperator:
        case Token.TokenKind.Plus:
        case Token.TokenKind.QuestionMark:
        case Token.TokenKind.RightBrace:
        case Token.TokenKind.RightBracket:
        case Token.TokenKind.RightParenthesis:
        case Token.TokenKind.Semicolon:
        case undefined:
            trace.exit();

            return NaiveParseSteps.readUnaryExpression(state, parser, trace.id);

        default:
            throw Assert.isNever(state.currentTokenKind);
    }

    let result: Ast.TUnaryExpression;

    if (ParseStateUtils.isRecursivePrimaryExpressionNext(state, state.tokenIndex)) {
        result = await parser.readRecursivePrimaryExpression(state, parser, primaryExpression, trace.id);
    } else {
        result = primaryExpression;
    }

    trace.exit();

    return result;
}
