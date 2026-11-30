// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ICancellationToken } from "./cancellationToken";
import { TraceManager } from "./trace";

export interface MaxDepthThreshold {
    readonly parsing: number;
    readonly disambiguation: number;
    readonly typeResolution: number;
    readonly scopeResolution: number;
}

// Twice the connector-only DataConnectors peaks, rounded up.
export const DefaultMaxDepthThreshold: MaxDepthThreshold = Object.freeze({
    parsing: 650,
    disambiguation: 20,
    typeResolution: 650,
    scopeResolution: 650,
});

export interface CommonSettings {
    readonly cancellationToken: ICancellationToken | undefined;
    readonly initialCorrelationId: number | undefined;
    readonly locale: string;
    readonly maxDepthThreshold?: MaxDepthThreshold;
    readonly traceManager: TraceManager;
}
