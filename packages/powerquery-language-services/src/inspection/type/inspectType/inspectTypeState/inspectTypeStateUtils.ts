// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { NodeIdMap } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { InspectionSettings } from "../../../../inspectionSettings";
import { InspectTypeState } from "./inspectTypeState";
import { TypeCache } from "../../../typeCache";

export function toInspectionSettings(inspectTypeState: InspectTypeState, trace: Trace): InspectionSettings {
    return {
        cancellationToken: inspectTypeState.cancellationToken,
        eachScopeById: inspectTypeState.eachScopeById,
        initialCorrelationId: trace.correlationId,
        isTypeDirectiveAllowed: inspectTypeState.isTypeDirectiveAllowed,
        isWorkspaceCacheAllowed: inspectTypeState.isWorkspaceCacheAllowed,
        library: inspectTypeState.library,
        locale: inspectTypeState.locale,
        maxDepthThreshold: inspectTypeState.maxDepthThreshold,
        parseBehavior: inspectTypeState.parseBehavior,
        parser: inspectTypeState.parser,
        traceManager: inspectTypeState.traceManager,
        typeStrategy: inspectTypeState.typeStrategy,
        newParseState: inspectTypeState.newParseState,
        parserEntryPoint: inspectTypeState.parserEntryPoint,
    };
}

export function fromInspectionSettings(
    inspectionSettings: InspectionSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    typeCache: TypeCache,
    correlationId: number,
): InspectTypeState {
    return {
        cancellationToken: inspectionSettings.cancellationToken,
        computingNodeIds: new Set<number>(),
        cachedCycleDependencies: new Map(),
        eachScopeById: inspectionSettings.eachScopeById,
        initialCorrelationId: correlationId,
        isTypeDirectiveAllowed: inspectionSettings.isTypeDirectiveAllowed,
        isWorkspaceCacheAllowed: inspectionSettings.isWorkspaceCacheAllowed,
        library: inspectionSettings.library,
        locale: inspectionSettings.locale,
        maxDepthThreshold: inspectionSettings.maxDepthThreshold,
        nodeIdMapCollection,
        parseBehavior: inspectionSettings.parseBehavior,
        parser: inspectionSettings.parser,
        scopeById: typeCache.scopeById,
        traceManager: inspectionSettings.traceManager,
        typeById: typeCache.typeById,
        typeResolutionDepth: 0,
        typeStrategy: inspectionSettings.typeStrategy,
        newParseState: inspectionSettings.newParseState,
        parserEntryPoint: inspectionSettings.parserEntryPoint,
    };
}
