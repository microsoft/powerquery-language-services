// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import {
    Ast,
    IdentifierUtils,
    Keyword,
    Type,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMapUtils,
    TXorNode,
    XorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { InspectionTraceConstant, TraceUtils } from "../../..";
import { inspectTypeFromChildAttributeIndex, inspectXor } from "./common";
import { InspectTypeState } from "./inspectTypeState";

export async function inspectTypeErrorHandlingExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeErrorHandlingExpression.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.TErrorHandlingExpression>(xorNode, Ast.NodeKind.ErrorHandlingExpression);

    // Grabs Ast.ErrorHandlingExpression.handler
    const handler: XorNode<Ast.CatchExpression | Ast.OtherwiseExpression> | undefined =
        NodeIdMapUtils.nthChildXorChecked<Ast.CatchExpression | Ast.OtherwiseExpression>(
            state.nodeIdMapCollection,
            xorNode.node.id,
            2,
            [Ast.NodeKind.CatchExpression, Ast.NodeKind.OtherwiseExpression],
        );

    // No handler exists, i.e. `try 0`
    if (handler === undefined) {
        trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(Type.RecordInstance) });

        return Type.RecordInstance;
    }

    const protectedExpression: TXorNode | undefined = NodeIdMapUtils.nthChildXor(
        state.nodeIdMapCollection,
        xorNode.node.id,
        1,
    );

    const protectedType: Type.TPowerQueryType =
        protectedExpression === undefined
            ? Type.UnknownInstance
            : await inspectXor(state, protectedExpression, trace.id);

    // A provably successful expression cannot enter its handler, but while the handler is
    // incomplete we retain its provisional type for editor inference.
    if (
        XorNodeUtils.isAst(handler) &&
        protectedExpression !== undefined &&
        XorNodeUtils.isAst(protectedExpression) &&
        isGuaranteedToSucceed(state, protectedExpression.node)
    ) {
        trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(protectedType) });

        return protectedType;
    }

    const errorHandlerResult: Type.TPowerQueryType = await inspectHandler(state, handler, trace.id);

    // Only strip errors at the protected expression's evaluation boundary.
    // None inside a record, list, or function still describes delayed evaluation.
    const result: Type.TPowerQueryType = TypeUtils.anyUnion(
        [...successfulOutcomes(protectedType), errorHandlerResult],
        state.traceManager,
        trace.id,
    );

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

function successfulOutcomes(type: Type.TPowerQueryType): ReadonlyArray<Type.TPowerQueryType> {
    if (TypeUtils.isAnyUnion(type)) {
        const outcomes: Type.TPowerQueryType[] = type.unionedTypePairs.flatMap(successfulOutcomes);

        // Null can be carried by the union itself; it is a successful result, not a handled error.
        if (type.isNullable && !outcomes.some((outcome: Type.TPowerQueryType) => outcome.isNullable)) {
            outcomes.push(Type.NullInstance);
        }

        return outcomes;
    }

    if (type.kind === Type.TypeKind.None) {
        return type.isNullable ? [Type.NullInstance] : [];
    }

    return [type];
}

async function inspectHandler(
    state: InspectTypeState,
    handler: XorNode<Ast.CatchExpression | Ast.OtherwiseExpression>,
    correlationId: number,
): Promise<Type.TPowerQueryType> {
    // If it's a catch handler, i.e. `try 1/0 catch () => "div by 0"`
    if (handler.node.kind === Ast.NodeKind.CatchExpression) {
        // We care about the evaluation of the function,
        // and as typing isn't allowed on a catch expression it requires an inspection on the function's body
        const fnExpression: XorNode<Ast.FunctionExpression> | undefined =
            NodeIdMapUtils.nthChildXorChecked<Ast.FunctionExpression>(state.nodeIdMapCollection, handler.node.id, 1, [
                Ast.NodeKind.FunctionExpression,
            ]);

        return fnExpression === undefined
            ? Type.UnknownInstance
            : await inspectTypeFromChildAttributeIndex(state, fnExpression, 3, correlationId);
    }

    if (handler.node.kind === Ast.NodeKind.OtherwiseExpression) {
        return await inspectTypeFromChildAttributeIndex(state, handler, 1, correlationId);
    }

    throw new PQP.CommonError.InvariantError(`should never be reached`);
}

// A value type is not proof of success: e.g. a call can fail even with a known return type.
function isGuaranteedToSucceed(state: InspectTypeState, expression: Ast.TNode): boolean {
    state.cancellationToken?.throwIfCancelled();

    switch (expression.kind) {
        case Ast.NodeKind.LiteralExpression:
        case Ast.NodeKind.EachExpression:
        case Ast.NodeKind.FunctionExpression:
            return true;

        case Ast.NodeKind.ParenthesizedExpression:
            return isGuaranteedToSucceed(state, expression.content);

        case Ast.NodeKind.ListExpression:
            // Ordinary items are deferred; don't assume that range bounds are.
            return expression.content.elements.every(
                (item: Ast.ICsv<Ast.TListItem>) => item.node.kind !== Ast.NodeKind.RangeExpression,
            );

        case Ast.NodeKind.RecordExpression:
            // Field evaluation is deferred, but the record constructor requires unique names.
            return hasUniqueNames(expression.content.elements, true);

        case Ast.NodeKind.LetExpression:
            // Bindings are lazy, so only the body must succeed once binding names are valid.
            return (
                hasUniqueNames(expression.variableList.elements, false) &&
                isGuaranteedToSucceed(state, expression.expression)
            );

        case Ast.NodeKind.IfExpression: {
            let condition: Ast.TExpression = expression.condition;

            while (condition.kind === Ast.NodeKind.ParenthesizedExpression) {
                state.cancellationToken?.throwIfCancelled();
                condition = condition.content;
            }

            // Only a syntactic logical literal proves both what branch runs and that evaluating
            // the condition cannot itself fail.
            return (
                condition.kind === Ast.NodeKind.LiteralExpression &&
                condition.literalKind === Ast.LiteralKind.Logical &&
                isGuaranteedToSucceed(
                    state,
                    condition.literal === Keyword.KeywordKind.True
                        ? expression.trueExpression
                        : expression.falseExpression,
                )
            );
        }

        default:
            return false;
    }
}

function hasUniqueNames(
    elements: ReadonlyArray<Ast.ICsv<Ast.GeneralizedIdentifierPairedExpression | Ast.IdentifierPairedExpression>>,
    allowGeneralizedIdentifier: boolean,
): boolean {
    const names: Set<string> = new Set();

    for (const { node } of elements) {
        // Identifier normalization does not decode all M character escapes.
        if (node.key.literal.startsWith('#"') && node.key.literal.includes("#(")) {
            return false;
        }

        const name: string | undefined = IdentifierUtils.getNormalizedIdentifier(node.key.literal, {
            allowGeneralizedIdentifier,
        });

        if (name === undefined || names.has(name)) {
            return false;
        }

        names.add(name);
    }

    return true;
}
