// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    Ast,
    IdentifierUtils,
    NormalizedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMap,
    NodeIdMapIterator,
    NodeIdMapUtils,
    TXorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { ArrayUtils } from "@microsoft/powerquery-parser";
import { FieldSpecificationKeyValuePair } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser/nodeIdMap/nodeIdMapIterator";
import { Trace } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { InspectionTraceConstant, TraceUtils } from "../../..";
import { inspectTypeFieldSpecification } from "./inspectTypeFieldSpecification";
import { InspectTypeState } from "./inspectTypeState";

export interface ExaminedFieldSpecificationList {
    readonly fields: Type.UnorderedFields;
    readonly isOpen: boolean;
}

// It's called an examination instead of inspection because it doesn't return TType.
export async function examineFieldSpecificationList(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<ExaminedFieldSpecificationList> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        examineFieldSpecificationList.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.FieldSpecificationList>(xorNode, Ast.NodeKind.FieldSpecificationList);

    const nodeIdMapCollection: NodeIdMap.Collection = state.nodeIdMapCollection;

    const fields: ReadonlyArray<[NormalizedIdentifier | undefined, Type.Field]> = await ArrayUtils.mapAsync(
        NodeIdMapIterator.iterFieldSpecificationList(nodeIdMapCollection, xorNode),
        async (fieldSpecification: FieldSpecificationKeyValuePair) => [
            IdentifierUtils.getNormalizedIdentifier(fieldSpecification.parsedKey),
            {
                type: await inspectTypeFieldSpecification(state, fieldSpecification.source, trace.id),
                sourceSpelling: fieldSpecification.parsedKey.sourceSpelling,
            },
        ],
    );

    const isOpen: boolean =
        fields.some(([key]: [NormalizedIdentifier | undefined, Type.Field]) => key === undefined) ||
        NodeIdMapUtils.nthChildXorChecked(nodeIdMapCollection, xorNode.node.id, 3, Ast.NodeKind.Constant) !== undefined;

    const result: ExaminedFieldSpecificationList = {
        fields: new Map(
            fields.filter(
                (entry: [NormalizedIdentifier | undefined, Type.Field]): entry is [NormalizedIdentifier, Type.Field] =>
                    entry[0] !== undefined,
            ),
        ),
        isOpen,
    };

    trace.exit();

    return result;
}
