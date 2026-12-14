// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    IdentifierUtils,
    NormalizedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { NodeIdMapIterator, TXorNode, XorNodeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { Assert } from "@microsoft/powerquery-parser";

import { InspectionTraceConstant, TraceUtils } from "../../..";
import { InspectTypeState } from "./inspectTypeState";
import { inspectXor } from "./common";
import { TypeStrategy } from "../../../inspectionSettings";

export async function inspectTypeRecord(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.Record | Type.DefinedRecord> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeRecord.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsRecord(xorNode);
    let result: Type.Record | Type.DefinedRecord;

    switch (state.typeStrategy) {
        case TypeStrategy.Extended: {
            const fields: Type.UnorderedFields = new Map();
            let isOpen: boolean = false;

            for (const keyValuePair of NodeIdMapIterator.iterRecord(state.nodeIdMapCollection, xorNode)) {
                const valueType: Type.TPowerQueryType = keyValuePair.value
                    ? // eslint-disable-next-line no-await-in-loop
                      await inspectXor(state, keyValuePair.value, trace.id)
                    : Type.UnknownInstance;

                const key: NormalizedIdentifier | undefined = IdentifierUtils.getNormalizedIdentifier(
                    keyValuePair.parsedKey,
                );

                if (key !== undefined) {
                    fields.set(key, { type: valueType, sourceSpelling: keyValuePair.parsedKey.sourceSpelling });
                } else {
                    isOpen = true;
                }
            }

            result = {
                kind: Type.TypeKind.Record,
                extendedKind: Type.ExtendedTypeKind.DefinedRecord,
                isNullable: false,
                fields,
                isOpen,
            };

            break;
        }

        case TypeStrategy.Primitive:
            result = Type.RecordInstance;
            break;

        default:
            throw Assert.isNever(state.typeStrategy);
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}
