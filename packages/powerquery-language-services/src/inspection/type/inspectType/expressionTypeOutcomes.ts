// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { TraceManager } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

export function unionExpressionOutcomes(
    outcomes: ReadonlyArray<Type.TPowerQueryType>,
    traceManager: TraceManager,
    correlationId: number,
): Type.TPowerQueryType {
    const result: Type.TPowerQueryType = TypeUtils.anyUnion(outcomes, traceManager, correlationId);

    if (result.kind !== Type.TypeKind.Any || result.extendedKind !== undefined) {
        return result;
    }

    // An unconstrained successful value cannot erase a separate null or failure outcome.
    const isNullable: boolean =
        result.isNullable || outcomes.some((outcome: Type.TPowerQueryType) => outcome.isNullable);

    const value: Type.Any = isNullable ? Type.NullableAnyInstance : Type.AnyInstance;

    return outcomes.some(hasErrorOutcome)
        ? {
              kind: Type.TypeKind.Any,
              extendedKind: Type.ExtendedTypeKind.AnyUnion,
              isNullable,
              unionedTypePairs: [value, Type.NoneInstance],
          }
        : value;
}

function hasErrorOutcome(type: Type.TPowerQueryType): boolean {
    return TypeUtils.isAnyUnion(type) ? type.unionedTypePairs.some(hasErrorOutcome) : type.kind === Type.TypeKind.None;
}
