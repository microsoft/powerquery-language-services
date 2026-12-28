// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as NaiveParseSteps from "../naiveParseSteps";
import { Ast, AstUtils } from "../../../language/ast";
import { Constant, ConstantUtils } from "../../../language/constant";
import { ParseState, ParseStateUtils } from "../../parseState";
import { CommonError } from "../../../common";
import { Parser } from "../../parser";
import { readUnaryExpression } from "../combinatorialParseSteps";
import { RecursiveDescentParser } from "../recursiveDescentParser";
import { Token } from "../../../language";
import { Trace } from "../../../common/trace";

export const CombinatorialParserV2: Parser = {
    ...RecursiveDescentParser,
    readUnaryExpression,
    // Keep incomplete logical operands transparent to type inspection until an actual `is` is read.
    readIsExpression: createExpressionReader(
        Constant.KeywordConstant.Is,
        AstUtils.isTIsExpression,
        Ast.NodeKind.LogicalExpression,
    ),
    readAsExpression: createExpressionReader(Constant.KeywordConstant.As, AstUtils.isTAsExpression),
    readEqualityExpression: createExpressionReader(Constant.EqualityOperator.EqualTo, AstUtils.isTEqualityExpression),
    readRelationalExpression: createExpressionReader(
        Constant.RelationalOperator.LessThan,
        AstUtils.isTRelationalExpression,
    ),
    readArithmeticExpression: createExpressionReader(
        Constant.ArithmeticOperator.Addition,
        AstUtils.isTArithmeticExpression,
    ),
    readMetadataExpression: createExpressionReader(Constant.KeywordConstant.Meta, AstUtils.isTMetadataExpression),
};

function createExpressionReader<T extends Ast.TLogicalExpression>(
    weakestOperator: Constant.TBinOpExpressionOperator,
    isResult: (node: Ast.TNode) => node is T,
    contextKind: Ast.TBinOpExpressionNodeKind = AstUtils.nodeKindFromTBinOpExpressionOperator(weakestOperator),
): (state: ParseState, parser: Parser, correlationId: number | undefined) => Promise<T> {
    const minPrecedence: number = ConstantUtils.binOpExpressionOperatorPrecedence(weakestOperator);

    return async (state: ParseState, parser: Parser, correlationId: number | undefined): Promise<T> => {
        const trace: Trace = state.traceManager.entry("CombinatorialParseV2", readBinOpExpression.name, correlationId);
        const contextId: number = ParseStateUtils.startContext(state, contextKind).id;
        const result: Ast.TLogicalExpression = await readBinOpExpression(state, parser, minPrecedence, trace.id);
        ParseStateUtils.deleteContext(state, contextId);
        trace.exit();

        if (!isResult(result)) {
            throw new CommonError.InvariantError("Unexpected binary expression kind", {
                kind: contextKind,
                actual: result.kind,
            });
        }

        return result;
    };
}

async function readBinOpExpression(
    state: ParseState,
    parser: Parser,
    minPrecedence: number,
    correlationId: number,
): Promise<Ast.TLogicalExpression> {
    const first: Ast.TUnaryExpression = await parser.readUnaryExpression(state, parser, correlationId);

    return readTail(first, Infinity, () =>
        ParseStateUtils.subtreeHeight(state.contextState.nodeIdMapCollection, first.id),
    );

    async function readTail(
        left: Ast.TLogicalExpression,
        maxPrecedence: number,
        getLeftHeight: () => number,
    ): Promise<Ast.TLogicalExpression> {
        const tokenKind: Token.TokenKind | undefined = state.currentTokenKind;

        const operator: Constant.TBinOpExpressionOperator | undefined =
            ConstantUtils.binOpExpressionOperatorKindFrom(tokenKind);

        if (tokenKind === undefined || operator === undefined) {
            return left;
        }

        const precedence: number = ConstantUtils.binOpExpressionOperatorPrecedence(operator);

        // Tighter operators must bind inside the right operand, never after a type such as `1 as number`.
        if (precedence < minPrecedence || precedence > maxPrecedence) {
            return left;
        }

        state.cancellationToken?.throwIfCancelled();

        const kind: Ast.TBinOpExpressionNodeKind = AstUtils.nodeKindFromTBinOpExpressionOperator(operator);
        const leftHeight: number = getLeftHeight();

        state.currentContextNode = ParseStateUtils.startContextAsParent(
            state,
            kind,
            left.id,
            correlationId,
            leftHeight,
        );

        const operatorConstant: Ast.TBinOpExpressionConstant = NaiveParseSteps.readTokenKindAsConstant(
            state,
            tokenKind,
            operator,
            correlationId,
        );

        const right: Ast.TLogicalExpression | Ast.TNullablePrimitiveType = await readRight(kind, precedence);

        const expression: Ast.TLogicalExpression = {
            ...ParseStateUtils.assertGetContextNodeMetadata(state),
            kind,
            isLeaf: false,
            left,
            operatorConstant,
            right,
        } as Ast.TLogicalExpression;

        ParseStateUtils.endContext(state, expression);

        return readTail(expression, precedence, () => combinedHeight(leftHeight, right.id));
    }

    function combinedHeight(leftHeight: number, rightId: number): number {
        // Only measure the new subtree, not the growing left spine.
        const rightHeight: number = ParseStateUtils.subtreeHeight(state.contextState.nodeIdMapCollection, rightId);

        return 1 + Math.max(leftHeight, rightHeight);
    }

    function readRight(
        kind: Ast.TBinOpExpressionNodeKind,
        precedence: number,
    ): Promise<Ast.TLogicalExpression | Ast.TNullablePrimitiveType> {
        switch (kind) {
            case Ast.NodeKind.AsExpression:
            case Ast.NodeKind.IsExpression:
                return parser.readNullablePrimitiveType(state, parser, correlationId);

            case Ast.NodeKind.MetadataExpression:
                return parser.readUnaryExpression(state, parser, correlationId);

            default:
                return readBinOpExpression(state, parser, precedence + 1, correlationId);
        }
    }
}
