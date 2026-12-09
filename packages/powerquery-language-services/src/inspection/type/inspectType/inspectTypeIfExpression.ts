// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Ast, Keyword, Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMapUtils,
    TXorNode,
    XorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { InspectionTraceConstant, TraceUtils } from "../../..";
import { inspectTypeFromChildAttributeIndex } from "./common";
import { InspectTypeState } from "./inspectTypeState";
import { retainTableSchemasForSelection } from "./inspectTypeField/tableSelectionAlternatives";
import { TypeStrategy } from "../../../inspectionSettings";
import { unionExpressionOutcomes } from "./expressionTypeOutcomes";

export async function inspectTypeIfExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeIfExpression.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.IfExpression>(xorNode, Ast.NodeKind.IfExpression);

    const condition: TXorNode | undefined = NodeIdMapUtils.nthChildXor(state.nodeIdMapCollection, xorNode.node.id, 1);

    const conditionType: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 1, trace.id);
    let result: Type.TPowerQueryType;

    if (conditionType.kind === Type.TypeKind.Unknown) {
        result = Type.UnknownInstance;
    } else if (
        TypeUtils.isAnyUnion(conditionType) ||
        (state.typeStrategy === TypeStrategy.Extended && conditionType.isNullable)
    ) {
        const outcomes: ConditionOutcomes = conditionOutcomes(conditionType);
        const branches: Type.TPowerQueryType[] = outcomes.mayError ? [Type.NoneInstance] : [];
        const complete: boolean = condition !== undefined && XorNodeUtils.isAst(condition);

        if (outcomes.whenTrue || (!complete && outcomes.whenFalse)) {
            branches.push(await inspectTypeFromChildAttributeIndex(state, xorNode, 3, trace.id));
        }

        if (outcomes.whenFalse || (!complete && outcomes.whenTrue)) {
            branches.push(await inspectTypeFromChildAttributeIndex(state, xorNode, 5, trace.id));
        }

        result = branches.length ? joinBranches(state, branches, trace.id) : Type.NoneInstance;
    } else if (conditionType.kind === Type.TypeKind.Any) {
        result = await createAnyUnion(state, xorNode, trace.id);
    } else if (conditionType.kind !== Type.TypeKind.Logical) {
        result = Type.NoneInstance;
    } else {
        const literalCondition: boolean | undefined = literalConditionValue(state, condition, conditionType);

        if (literalCondition === undefined) {
            result = await createAnyUnion(state, xorNode, trace.id);
        } else if (literalCondition) {
            // Attribute index 3 is the expression after "then".
            result = await inspectTypeFromChildAttributeIndex(state, xorNode, 3, trace.id);
        } else {
            // Attribute index 5 is the expression after "else".
            result = await inspectTypeFromChildAttributeIndex(state, xorNode, 5, trace.id);
        }
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

interface ConditionOutcomes {
    readonly whenTrue: boolean;
    readonly whenFalse: boolean;
    readonly mayError: boolean;
}

// Track errors separately from branch reachability: `b or (error "bad")` can be true or fail, but cannot be false.
function conditionOutcomes(type: Type.TPowerQueryType): ConditionOutcomes {
    if (TypeUtils.isAnyUnion(type)) {
        const members: ReadonlyArray<ConditionOutcomes> = type.unionedTypePairs.map(conditionOutcomes);

        return {
            whenTrue: members.some((member: ConditionOutcomes) => member.whenTrue),
            whenFalse: members.some((member: ConditionOutcomes) => member.whenFalse),
            mayError: type.isNullable || members.some((member: ConditionOutcomes) => member.mayError),
        };
    }

    if (TypeUtils.isLogicalLiteral(type)) {
        return { whenTrue: type.normalizedLiteral, whenFalse: !type.normalizedLiteral, mayError: type.isNullable };
    }

    const mayBeLogical: boolean = type.kind === Type.TypeKind.Logical || type.kind === Type.TypeKind.Any;

    return { whenTrue: mayBeLogical, whenFalse: mayBeLogical, mayError: !mayBeLogical || type.isNullable };
}

// Recognize `if (true) then 1 else 2` even without Extended literal inference, but do not trust provisional literals.
function literalConditionValue(
    state: InspectTypeState,
    condition: TXorNode | undefined,
    conditionType: Type.TLogical,
): boolean | undefined {
    // A partial expression can provisionally infer a literal, and a nullable literal still has
    // an invalid condition path. Neither proves that exactly one branch is reachable.
    if (
        state.typeStrategy === TypeStrategy.Extended &&
        condition !== undefined &&
        XorNodeUtils.isAst(condition) &&
        TypeUtils.isLogicalLiteral(conditionType) &&
        !conditionType.isNullable
    ) {
        return conditionType.normalizedLiteral;
    }

    while (condition?.node.kind === Ast.NodeKind.ParenthesizedExpression) {
        state.cancellationToken?.throwIfCancelled();
        condition = NodeIdMapUtils.nthChildXor(state.nodeIdMapCollection, condition.node.id, 1);
    }

    if (
        condition !== undefined &&
        XorNodeUtils.isAstChecked<Ast.LiteralExpression>(condition, Ast.NodeKind.LiteralExpression) &&
        condition.node.literalKind === Ast.LiteralKind.Logical
    ) {
        return condition.node.literal === Keyword.KeywordKind.True;
    }

    return undefined;
}

async function createAnyUnion(
    state: InspectTypeState,
    xorNode: XorNode<Ast.IfExpression>,
    correlationId: number,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        createAnyUnion.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    const trueExprType: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 3, trace.id);
    const falseExprType: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 5, trace.id);

    const result: Type.TPowerQueryType = joinBranches(state, [trueExprType, falseExprType], trace.id);

    trace.exit();

    return result;
}

// Keep errors and selection evidence when joining reachable results: `(if b then t else #table({"Y"}, {}))[X]`
// still needs the schema that the abstract table `t` can absorb.
function joinBranches(
    state: InspectTypeState,
    branches: ReadonlyArray<Type.TPowerQueryType>,
    correlationId: number,
): Type.TPowerQueryType {
    return retainTableSchemasForSelection(
        unionExpressionOutcomes(branches, state.traceManager, correlationId),
        branches,
    );
}
