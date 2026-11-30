// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { TXorNode } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { inspectTypeFromChildAttributeIndex } from "./common";
import { InspectTypeState } from "./inspectTypeState";

export async function inspectTypeAsExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number,
): Promise<Type.TPowerQueryType> {
    const operand: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 0, correlationId);
    const annotation: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 2, correlationId);

    return assertType(state, operand, annotation, correlationId);
}

function assertType(
    state: InspectTypeState,
    operand: Type.TPowerQueryType,
    annotation: Type.TPowerQueryType,
    correlationId: number,
): Type.TPowerQueryType {
    if (operand.kind === Type.TypeKind.None || annotation.kind === Type.TypeKind.Any) {
        return operand;
    } else if (TypeUtils.isAnyUnion(operand)) {
        const results: Type.TPowerQueryType[] = operand.unionedTypePairs.map((member: Type.TPowerQueryType) =>
            assertType(state, member, annotation, correlationId),
        );

        // A union can admit null independently of its members.
        if (operand.isNullable && !operand.unionedTypePairs.some((member: Type.TPowerQueryType) => member.isNullable)) {
            results.push(assertType(state, Type.NullInstance, annotation, correlationId));
        }

        return TypeUtils.anyUnion(results, state.traceManager, correlationId);
    } else if (annotation.kind === Type.TypeKind.Unknown) {
        return annotation;
    }

    const acceptsNull: boolean = annotation.isNullable || annotation.kind === Type.TypeKind.Null;

    if (operand.kind === Type.TypeKind.Null) {
        return acceptsNull ? Type.NullInstance : Type.NoneInstance;
    } else if (operand.kind === Type.TypeKind.Unknown || operand.kind === Type.TypeKind.Any) {
        return annotation.kind === Type.TypeKind.Null ? Type.NullInstance : annotation;
    }

    let nonNullResult: Type.TPowerQueryType;

    if (operand.kind === annotation.kind || annotation.kind === Type.TypeKind.AnyNonNull) {
        if (!operand.isNullable || acceptsNull) {
            return operand;
        }

        nonNullResult = { ...operand, isNullable: false };
    } else if (operand.kind === Type.TypeKind.AnyNonNull && annotation.kind !== Type.TypeKind.Null) {
        nonNullResult = { ...annotation, isNullable: false };
    } else {
        nonNullResult = Type.NoneInstance;
    }

    return operand.isNullable
        ? TypeUtils.anyUnion(
              [nonNullResult, acceptsNull ? Type.NullInstance : Type.NoneInstance],
              state.traceManager,
              correlationId,
          )
        : nonNullResult;
}
