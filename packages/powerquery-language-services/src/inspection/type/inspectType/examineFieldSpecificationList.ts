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

    const specifications: ReadonlyArray<FieldSpecificationKeyValuePair> = NodeIdMapIterator.iterFieldSpecificationList(
        nodeIdMapCollection,
        xorNode,
    );

    const types: ReadonlyArray<Type.TPowerQueryType> = await ArrayUtils.mapAsync(
        specifications,
        (specification: FieldSpecificationKeyValuePair) =>
            inspectTypeFieldSpecification(state, specification.source, trace.id),
    );

    const fields: Type.UnorderedFields = new Map();

    let isOpen: boolean =
        NodeIdMapUtils.nthChildXorChecked(nodeIdMapCollection, xorNode.node.id, 3, Ast.NodeKind.Constant) !== undefined;

    for (const [index, { parsedKey }] of specifications.entries()) {
        const key: NormalizedIdentifier | undefined = IdentifierUtils.getNormalizedIdentifier(parsedKey);

        if (key === undefined) {
            isOpen = true;
        } else {
            fields.set(key, { type: types[index], sourceSpelling: parsedKey.sourceSpelling });
        }
    }

    trace.exit();

    return { fields, isOpen };
}
