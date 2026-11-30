// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { NodeIdMap, NodeIdMapUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { ResultUtils } from "@microsoft/powerquery-parser";
import { Type } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

import { assertGetOrCreateNodeScope, getOrCreateScopeItemType, inspectXor } from "./inspectType";
import { InspectionSettings, InspectionTraceConstant } from "../..";
import { InspectTypeState, InspectTypeStateUtils } from "./inspectType/inspectTypeState";
import { NodeScope, ScopeTypeByKey, ScopeUtils, TScopeItem } from "../scope";
import { TypeCache, TypeCacheUtils } from "../typeCache";

export type TriedScopeType = PQP.Result<ScopeTypeByKey, PQP.CommonError.CommonError>;

export type TriedType = PQP.Result<Type.TPowerQueryType, PQP.CommonError.CommonError>;

type TriedScopeTypeTaskById = Map<string, Promise<TriedScopeType>>;
type TriedTypeTaskById = Map<string, Promise<TriedType>>;

// Only identical roots share work; merging different roots would need dependency tracking for mutual-recursion cycles.
const triedScopeTypeTaskByCache: WeakMap<TypeCache, TriedScopeTypeTaskById> = new WeakMap();
const triedTypeTaskByCache: WeakMap<TypeCache, TriedTypeTaskById> = new WeakMap();

function inspectionTaskKey(settings: InspectionSettings, nodeId: number): string {
    const thresholds: PQP.MaxDepthThreshold = settings.maxDepthThreshold ?? PQP.DefaultMaxDepthThreshold;

    return `${nodeId}:${thresholds.typeResolution}:${thresholds.scopeResolution}`;
}

export async function tryScopeType(
    settings: InspectionSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    nodeId: number,
    // If a TypeCache is given, then potentially add to its values and include it as part of the return,
    // Else create a new TypeCache and include it in the return.
    typeCache: TypeCache = TypeCacheUtils.emptyCache(),
): Promise<TriedScopeType> {
    const trace: Trace = settings.traceManager.entry(
        InspectionTraceConstant.InspectScopeType,
        tryScopeType.name,
        settings.initialCorrelationId,
    );

    settings.cancellationToken?.throwIfCancelled();

    let triedScopeTypeTaskById: TriedScopeTypeTaskById | undefined = triedScopeTypeTaskByCache.get(typeCache);

    if (triedScopeTypeTaskById === undefined) {
        triedScopeTypeTaskById = new Map();
        triedScopeTypeTaskByCache.set(typeCache, triedScopeTypeTaskById);
    }

    const taskKey: string = inspectionTaskKey(settings, nodeId);
    let resultTask: Promise<TriedScopeType> | undefined = triedScopeTypeTaskById.get(taskKey);
    const ownsResultTask: boolean = resultTask === undefined;

    if (resultTask === undefined) {
        resultTask = ResultUtils.ensureResultAsync(
            () =>
                inspectScopeType(
                    InspectTypeStateUtils.fromInspectionSettings(settings, nodeIdMapCollection, typeCache, trace.id),
                    nodeId,
                    trace.id,
                ),
            settings.locale,
        );

        triedScopeTypeTaskById.set(taskKey, resultTask);
    }

    try {
        const result: TriedScopeType = await resultTask;
        trace.exit({ [TraceConstant.IsError]: result.kind, cacheHit: !ownsResultTask });

        return result;
    } finally {
        if (ownsResultTask && triedScopeTypeTaskById.get(taskKey) === resultTask) {
            triedScopeTypeTaskById.delete(taskKey);
        }
    }
}

export async function tryType(
    settings: InspectionSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    nodeId: number,
    // If a TypeCache is given, then potentially add to its values and include it as part of the return,
    // Else create a new TypeCache and include it in the return.
    typeCache: TypeCache = TypeCacheUtils.emptyCache(),
): Promise<TriedType> {
    const trace: Trace = settings.traceManager.entry(
        InspectionTraceConstant.InspectType,
        tryType.name,
        settings.initialCorrelationId,
    );

    settings.cancellationToken?.throwIfCancelled();

    let triedTypeTaskById: TriedTypeTaskById | undefined = triedTypeTaskByCache.get(typeCache);

    if (triedTypeTaskById === undefined) {
        triedTypeTaskById = new Map();
        triedTypeTaskByCache.set(typeCache, triedTypeTaskById);
    }

    const taskKey: string = inspectionTaskKey(settings, nodeId);
    let resultTask: Promise<TriedType> | undefined = triedTypeTaskById.get(taskKey);
    const ownsResultTask: boolean = resultTask === undefined;

    if (resultTask === undefined) {
        resultTask = ResultUtils.ensureResultAsync(
            () =>
                inspectXor(
                    InspectTypeStateUtils.fromInspectionSettings(settings, nodeIdMapCollection, typeCache, trace.id),
                    NodeIdMapUtils.assertXor(nodeIdMapCollection, nodeId),
                    trace.id,
                ),
            settings.locale,
        );

        triedTypeTaskById.set(taskKey, resultTask);
    }

    try {
        const result: TriedType = await resultTask;
        trace.exit({ [TraceConstant.IsError]: result.kind, cacheHit: !ownsResultTask });

        return result;
    } finally {
        // Keep only completed values in typeById. A rejected, cancelled or failed request must be retryable.
        if (ownsResultTask && triedTypeTaskById.get(taskKey) === resultTask) {
            triedTypeTaskById.delete(taskKey);
        }
    }
}

async function inspectScopeType(
    state: InspectTypeState,
    nodeId: number,
    correlationId: number,
): Promise<ScopeTypeByKey> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectScopeType,
        inspectScopeType.name,
        correlationId,
    );

    const nodeScope: NodeScope = await assertGetOrCreateNodeScope(state, nodeId, trace.id);

    // Resolve types on-demand instead of eagerly.
    // The resolver closure captures the state, preserving the typeById cache side-effect.
    const result: ScopeTypeByKey = ScopeUtils.createScopeTypeByKey(
        nodeScope,
        async (scopeItem: TScopeItem): Promise<Type.TPowerQueryType> => {
            const cachedType: Type.TPowerQueryType | undefined = state.typeById.get(scopeItem.nodeId);

            if (cachedType !== undefined) {
                return cachedType;
            }

            const scopeItemType: Type.TPowerQueryType = await getOrCreateScopeItemType(state, scopeItem);
            state.typeById.set(scopeItem.nodeId, scopeItemType);

            return scopeItemType;
        },
    );

    trace.exit();

    return result;
}
