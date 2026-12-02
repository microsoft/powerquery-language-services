// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ArrayUtils, Assert, CommonError, Result, ResultUtils } from "../../common";
import { NodeIdMap, NodeIdMapIterator, XorNodeUtils } from ".";
import { TXorNode, XorNode } from "./xorNode";
import { Ast } from "../../language";

// Builds up an TXorNode path starting from nodeId and goes up to the root of the Ast.
export function assertAncestry(nodeIdMapCollection: NodeIdMap.Collection, nodeId: number): ReadonlyArray<TXorNode> {
    const ids: number[] = Assert.asDefined(collectAncestryIds(nodeIdMapCollection, nodeId));

    return NodeIdMapIterator.assertIterXor(nodeIdMapCollection, ids);
}

export function tryAncestry(
    nodeIdMapCollection: NodeIdMap.Collection,
    nodeId: number,
    threshold: number,
    locale: string,
): Result<ReadonlyArray<TXorNode>, CommonError.CommonError> {
    const ids: number[] | undefined = collectAncestryIds(nodeIdMapCollection, nodeId, threshold);

    return ids === undefined
        ? ResultUtils.error(new CommonError.CommonError(new CommonError.MaxDepthReachedError(threshold, locale)))
        : ResultUtils.ensureResult(() => NodeIdMapIterator.assertIterXor(nodeIdMapCollection, ids), locale);
}

function collectAncestryIds(
    nodeIdMapCollection: NodeIdMap.Collection,
    nodeId: number,
    threshold?: number,
): number[] | undefined {
    const ancestryIds: number[] = [];
    let currentId: number | undefined = nodeId;

    while (currentId !== undefined) {
        if (threshold !== undefined && ancestryIds.length >= threshold) {
            return undefined;
        }

        ancestryIds.push(currentId);
        currentId = nodeIdMapCollection.parentIdById.get(currentId);
    }

    return ancestryIds;
}

export function assertNth(ancestry: ReadonlyArray<TXorNode>, ancestryIndex: number): TXorNode {
    return Assert.asDefined(nth(ancestry, ancestryIndex), "ancestryIndex was out of bounds", {
        ancestryLength: ancestry.length,
        ancestryIndex,
    });
}

export function assertNthChecked<T extends Ast.TNode>(
    ancestry: ReadonlyArray<TXorNode>,
    ancestryIndex: number,
    expectedNodeKinds: ReadonlyArray<T["kind"]> | T["kind"],
): XorNode<T> {
    const xorNode: TXorNode = assertNth(ancestry, ancestryIndex);
    XorNodeUtils.assertIsNodeKind(xorNode, expectedNodeKinds);

    return xorNode;
}

export function findNodeKind<T extends Ast.TNode>(
    ancestry: ReadonlyArray<TXorNode>,
    expectedNodeKinds: ReadonlyArray<T["kind"]> | T["kind"],
): XorNode<T> | undefined {
    for (const xorNode of ancestry) {
        if (XorNodeUtils.isNodeKind<T>(xorNode, expectedNodeKinds)) {
            return xorNode;
        }
    }

    return undefined;
}

export function indexOfNodeKind<T extends Ast.TNode>(
    ancestry: ReadonlyArray<TXorNode>,
    expectedNodeKinds: ReadonlyArray<T["kind"]> | T["kind"],
): number | undefined {
    for (const [xorNode, index] of ArrayUtils.enumerate(ancestry)) {
        if (XorNodeUtils.isNodeKind<T>(xorNode, expectedNodeKinds)) {
            return index;
        }
    }

    return undefined;
}

export function nth(ancestry: ReadonlyArray<TXorNode>, ancestryIndex: number): TXorNode | undefined {
    return ancestry[ancestryIndex];
}

export function nthChecked<T extends Ast.TNode>(
    ancestry: ReadonlyArray<TXorNode>,
    ancestryIndex: number,
    expectedNodeKinds: ReadonlyArray<T["kind"]> | T["kind"],
): XorNode<T> | undefined {
    const xorNode: TXorNode | undefined = nth(ancestry, ancestryIndex);

    return xorNode && XorNodeUtils.isNodeKind(xorNode, expectedNodeKinds) ? xorNode : undefined;
}
