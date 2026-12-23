// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as NaiveParseSteps from "./naiveParseSteps";
import { Ast, AstUtils } from "../../language/ast";
import { Constant, ConstantUtils } from "../../language/constant";
import { ParseState, ParseStateUtils } from "../parseState";
import { CommonError } from "../../common";
import { Parser } from "../parser";
import { readUnaryExpression } from "./combinatorialParseSteps";
import { RecursiveDescentParser } from "./recursiveDescentParser";
import { Token } from "../../language";
import { Trace } from "../../common/trace";

export const CombinatorialParserV3: Parser = {
    ...RecursiveDescentParser,
    readUnaryExpression,
    readNullCoalescingExpression: createExpressionReader(
        Constant.MiscConstant.NullCoalescingOperator,
        AstUtils.isTNullCoalescingExpression,
    ),
    readLogicalExpression: createExpressionReader(Constant.LogicalOperator.Or, AstUtils.isTLogicalExpression),
    readIsExpression: createExpressionReader(Constant.KeywordConstant.Is, AstUtils.isTIsExpression),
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

function createExpressionReader<T extends Ast.TNullCoalescingExpression>(
    weakestOperator: Constant.TBinOpExpressionOperator,
    isResult: (node: Ast.TNode) => node is T,
): (state: ParseState, parser: Parser, correlationId: number | undefined) => Promise<T> {
    const kind: Ast.TBinOpExpressionNodeKind = AstUtils.nodeKindFromTBinOpExpressionOperator(weakestOperator);
    const minPrecedence: number = ConstantUtils.binOpExpressionOperatorPrecedence(weakestOperator);

    return async (state: ParseState, parser: Parser, correlationId: number | undefined): Promise<T> => {
        const trace: Trace = state.traceManager.entry("CombinatorialParserV3", readBinOpExpression.name, correlationId);
        const contextId: number = ParseStateUtils.startContext(state, kind).id;
        const result: Ast.TNullCoalescingExpression = await readBinOpExpression(state, parser, minPrecedence, trace.id);
        ParseStateUtils.deleteContext(state, contextId);
        trace.exit();

        if (!isResult(result)) {
            throw new CommonError.InvariantError("Unexpected binary expression kind", { kind, actual: result.kind });
        }

        return result;
    };
}

interface RightOperand {
    readonly right: Ast.TNullCoalescingExpression | Ast.TNullablePrimitiveType;
    readonly nextMaxPrecedence: number;
}

async function readBinOpExpression(
    state: ParseState,
    parser: Parser,
    minPrecedence: number,
    correlationId: number,
): Promise<Ast.TNullCoalescingExpression> {
    const first: Ast.TUnaryExpression = await parser.readUnaryExpression(state, parser, correlationId);

    return readTail(first, Infinity, () =>
        ParseStateUtils.subtreeHeight(state.contextState.nodeIdMapCollection, first.id),
    );

    async function readTail(
        left: Ast.TNullCoalescingExpression,
        maxPrecedence: number,
        getLeftHeight: () => number,
    ): Promise<Ast.TNullCoalescingExpression> {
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

        const { right, nextMaxPrecedence }: RightOperand = await readRight(kind, precedence);

        const expression: Ast.TNullCoalescingExpression = {
            ...ParseStateUtils.assertGetContextNodeMetadata(state),
            kind,
            isLeaf: false,
            left,
            operatorConstant,
            right,
        } as Ast.TNullCoalescingExpression;

        ParseStateUtils.endContext(state, expression);

        return readTail(expression, nextMaxPrecedence, () => combinedHeight(leftHeight, right.id));
    }

    function combinedHeight(leftHeight: number, rightId: number): number {
        // Only measure the new subtree, not the growing left spine.
        const rightHeight: number = ParseStateUtils.subtreeHeight(state.contextState.nodeIdMapCollection, rightId);

        return 1 + Math.max(leftHeight, rightHeight);
    }

    async function readRight(kind: Ast.TBinOpExpressionNodeKind, precedence: number): Promise<RightOperand> {
        switch (kind) {
            case Ast.NodeKind.AsExpression:
            case Ast.NodeKind.IsExpression:
                return {
                    right: await parser.readNullablePrimitiveType(state, parser, correlationId),
                    nextMaxPrecedence: precedence,
                };

            case Ast.NodeKind.MetadataExpression:
                return {
                    right: await parser.readUnaryExpression(state, parser, correlationId),
                    nextMaxPrecedence: precedence,
                };

            case Ast.NodeKind.NullCoalescingExpression:
                // Only ?? binds an operator of equal precedence on its right.
                return {
                    right: await readBinOpExpression(state, parser, precedence, correlationId),
                    nextMaxPrecedence: precedence - 1,
                };

            default:
                return {
                    right: await readBinOpExpression(state, parser, precedence + 1, correlationId),
                    nextMaxPrecedence: precedence,
                };
        }
    }
}
