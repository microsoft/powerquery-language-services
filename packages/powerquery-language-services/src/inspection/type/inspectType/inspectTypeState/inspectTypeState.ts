// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { NodeIdMap } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { InspectionSettings } from "../../../../inspectionSettings";
import { ScopeById } from "../../../scope";
import { TypeById } from "../../../typeCache";

export interface InspectTypeState extends InspectionSettings {
    readonly cycleDependencies?: Set<number>;
    readonly cachedCycleDependencies: Map<number, ReadonlyMap<number, boolean>>;
    readonly deferredBindings?: ReadonlySet<number>;
    readonly typeResolutionDepth: number;
    readonly typeById: TypeById;
    readonly nodeIdMapCollection: NodeIdMap.Collection;
    readonly scopeById: ScopeById;
    // Tracks node IDs currently being computed to break infinite cycles
    // in recursive type analysis (e.g. `let f = (x) => @f(x) in @f(1)`).
    readonly computingNodeIds: Set<number>;
}
