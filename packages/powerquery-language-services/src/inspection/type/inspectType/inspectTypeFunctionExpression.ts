// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Ast, Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { TXorNode, XorNodeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Assert } from "@microsoft/powerquery-parser";

import { InspectionTraceConstant, TraceUtils } from "../../..";
import { inspectParameterAnnotation, inspectTypeFromChildAttributeIndex } from "./common";
import { PseduoFunctionExpressionType, pseudoFunctionExpressionType } from "../../pseudoFunctionExpressionType";
import { InspectTypeState } from "./inspectTypeState";
import { TypeStrategy } from "../../../inspectionSettings";

export async function inspectTypeFunctionExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeFunctionExpression.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.FunctionExpression>(xorNode, Ast.NodeKind.FunctionExpression);

    let result: Type.TPowerQueryType;

    switch (state.typeStrategy) {
        case TypeStrategy.Extended: {
            const pseudoType: PseduoFunctionExpressionType = pseudoFunctionExpressionType(
                state.nodeIdMapCollection,
                xorNode,
            );

            const expressionType: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(
                state,
                xorNode,
                3,
                trace.id,
            );

            const returnType: Type.TPowerQueryType = inspectReturnType(
                state,
                expressionType,
                pseudoType.returnType,
                trace.id,
            );

            const parameters: Type.FunctionParameter[] = [];

            for (const pseudoParameter of pseudoType.parameters) {
                const annotationType: Type.TPrimitiveType | undefined =
                    pseudoParameter.annotation === undefined
                        ? undefined
                        : // eslint-disable-next-line no-await-in-loop
                          await inspectParameterAnnotation(state, pseudoParameter.annotation, trace.id);

                parameters.push({
                    nameLiteral: pseudoParameter.name.literal,
                    isNullable: annotationType?.isNullable ?? pseudoParameter.isNullable,
                    isOptional: pseudoParameter.isOptional,
                    type: annotationType?.kind ?? pseudoParameter.type,
                });
            }

            // Creating the closure doesn't evaluate its body; errors belong in the return type.
            result = {
                kind: Type.TypeKind.Function,
                extendedKind: Type.ExtendedTypeKind.DefinedFunction,
                isNullable: false,
                parameters,
                returnType,
            };

            break;
        }

        case TypeStrategy.Primitive:
            // Primitive inference describes the callable value, not what invoking it might return.
            result = Type.FunctionInstance;
            break;

        default:
            Assert.isNever(state.typeStrategy);
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

function inspectReturnType(
    state: InspectTypeState,
    expressionType: Type.TPowerQueryType,
    annotationType: Type.TPrimitiveType,
    correlationId: number,
): Type.TPowerQueryType {
    const acceptsNull: boolean = annotationType.isNullable || annotationType.kind === Type.TypeKind.Null;

    if (annotationType.kind === Type.TypeKind.Any) {
        return expressionType;
    } else if (expressionType.extendedKind === Type.ExtendedTypeKind.AnyUnion) {
        const returnTypes: Type.TPowerQueryType[] = expressionType.unionedTypePairs.map((type: Type.TPowerQueryType) =>
            inspectReturnType(state, type, annotationType, correlationId),
        );

        // Null can live on the union wrapper or on a member that was narrowed above.
        if (expressionType.isNullable && !returnTypes.some((type: Type.TPowerQueryType) => type.isNullable)) {
            returnTypes.push(acceptsNull ? Type.NullInstance : Type.NoneInstance);
        }

        return TypeUtils.anyUnion(returnTypes, state.traceManager, correlationId);
    } else if (expressionType.kind === Type.TypeKind.Any || expressionType.kind === Type.TypeKind.Unknown) {
        return annotationType;
    }

    if (expressionType.kind === Type.TypeKind.None && expressionType.isNullable && acceptsNull) {
        return TypeUtils.anyUnion([Type.NullInstance, Type.NoneInstance], state.traceManager, correlationId);
    }

    // A return annotation can narrow a value, but cannot supply one when the body produces none.
    if (expressionType.kind === Type.TypeKind.None || expressionType.kind === Type.TypeKind.NotApplicable) {
        return Type.NoneInstance;
    }

    // Intersect the non-null values separately: different primitive kinds can still share null.
    const admitsNull: boolean =
        (expressionType.isNullable || expressionType.kind === Type.TypeKind.Null) && acceptsNull;

    if (expressionType.kind === Type.TypeKind.Null || annotationType.kind === Type.TypeKind.Null) {
        return admitsNull ? Type.NullInstance : Type.NoneInstance;
    } else if (expressionType.kind === annotationType.kind || annotationType.kind === Type.TypeKind.AnyNonNull) {
        // The annotation accepts the body's non-null values, including any known literals or fields.
        return { ...expressionType, isNullable: admitsNull };
    } else if (expressionType.kind === Type.TypeKind.AnyNonNull) {
        // In the reverse direction it is the annotation, not the body, that identifies the successful kind.
        return { ...annotationType, isNullable: admitsNull };
    } else {
        return admitsNull ? Type.NullInstance : Type.NoneInstance;
    }
}
