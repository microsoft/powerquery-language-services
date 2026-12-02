// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { TXorNode } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { allForAnyUnion, inspectTypeFromChildAttributeIndex } from "./common";
import { InspectTypeState } from "./inspectTypeState";

export async function inspectTypeIsExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number,
): Promise<Type.TPowerQueryType> {
    const operand: Type.TPowerQueryType = await inspectTypeFromChildAttributeIndex(state, xorNode, 0, correlationId);

    // `is` needs a value to test. A definite error prevents the test; an error in a union
    // prevents it only on that path, so the other paths can still produce a boolean.
    if (operand.kind === Type.TypeKind.None) {
        return Type.NoneInstance;
    } else if (
        TypeUtils.isAnyUnion(operand) &&
        !allForAnyUnion(operand, (member: Type.TPowerQueryType) => member.kind !== Type.TypeKind.None)
    ) {
        return TypeUtils.anyUnion([Type.LogicalInstance, Type.NoneInstance], state.traceManager, correlationId);
    }

    return Type.LogicalInstance;
}
