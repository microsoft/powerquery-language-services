// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { Assert, ResultUtils } from "@microsoft/powerquery-parser";
import { Ast, Type } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMapIterator,
    NodeIdMapUtils,
    TXorNode,
    XorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { DereferencedIdentifierKind, TDereferencedIdentifier } from "../../dereferencedIdentifier";
import { ExternalType, ExternalTypeUtils } from "../../../externalType";
import { InspectionTraceConstant, TraceUtils } from "../../..";
import { InspectTypeState, InspectTypeStateUtils } from "./inspectTypeState";
import { inspectXor } from "./common";
import { tryBuildDereferencedIdentifierPath } from "../../dereferencedIdentifier/dereferencedIdentifierUtils";
import { tryInspectTypeIntrinsicInvokeExpression } from "./inspectTypeIntrinsic";

export async function inspectTypeInvokeExpression(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeInvokeExpression.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.InvokeExpression>(xorNode, Ast.NodeKind.InvokeExpression);

    const intrinsicType: Type.TPowerQueryType | undefined = await tryInspectTypeIntrinsicInvokeExpression(
        state,
        xorNode,
        trace.id,
    );

    if (intrinsicType !== undefined) {
        trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(intrinsicType) });

        return intrinsicType;
    }

    const request: ExternalType.ExternalInvocationTypeRequest | undefined = await externalInvokeRequest(
        state,
        xorNode,
        trace.id,
    );

    if (request !== undefined) {
        const type: Type.TPowerQueryType | undefined = state.library.externalTypeResolver(request);

        if (type !== undefined) {
            trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(type) });

            return type;
        }
    }

    const previousSibling: TXorNode = NodeIdMapUtils.assertRecursiveExpressionPreviousSibling(
        state.nodeIdMapCollection,
        xorNode.node.id,
    );

    const previousSiblingType: Type.TPowerQueryType = await inspectXor(state, previousSibling, trace.id);

    let result: Type.TPowerQueryType;

    if (previousSiblingType.kind === Type.TypeKind.Any) {
        result = Type.AnyInstance;
    } else if (previousSiblingType.kind !== Type.TypeKind.Function) {
        result = Type.NoneInstance;
    } else if (previousSiblingType.extendedKind === Type.ExtendedTypeKind.DefinedFunction) {
        result = previousSiblingType.returnType;

        if (XorNodeUtils.isAst(xorNode)) {
            // Arguments are evaluated before the body, so even `((x) => true)(error "bad")` cannot return true.
            for (const argument of NodeIdMapIterator.iterInvokeExpression(state.nodeIdMapCollection, xorNode)) {
                // eslint-disable-next-line no-await-in-loop
                const argumentType: Type.TPowerQueryType = await inspectXor(state, argument, trace.id);

                if (argumentType.kind === Type.TypeKind.None && !argumentType.isNullable) {
                    result = Type.NoneInstance;
                    break;
                }
            }
        }
    } else {
        result = Type.AnyInstance;
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

async function externalInvokeRequest(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<ExternalType.ExternalInvocationTypeRequest | undefined> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        externalInvokeRequest.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    const identifier: XorNode<Ast.IdentifierExpression> | undefined = NodeIdMapUtils.invokeExpressionIdentifier(
        state.nodeIdMapCollection,
        xorNode.node.id,
    );

    if (identifier === undefined) {
        trace.exit();

        return undefined;
    }

    const triedDereferencedIdentifier: PQP.Result<
        ReadonlyArray<TDereferencedIdentifier>,
        PQP.CommonError.CommonError
    > = await tryBuildDereferencedIdentifierPath(
        InspectTypeStateUtils.toInspectionSettings(state, trace),
        state.nodeIdMapCollection,
        identifier,
        state.scopeById,
    );

    if (ResultUtils.isError(triedDereferencedIdentifier)) {
        if (PQP.CommonError.isEarlyExitError(triedDereferencedIdentifier.error.innerError)) {
            trace.exit({ [TraceConstant.IsThrowing]: true });
            throw triedDereferencedIdentifier.error;
        }

        return undefined;
    }

    const endOfPath: TDereferencedIdentifier = Assert.asDefined(
        triedDereferencedIdentifier.value[triedDereferencedIdentifier.value.length - 1],
    );

    if (endOfPath.kind !== DereferencedIdentifierKind.External) {
        return undefined;
    }

    const types: Type.TPowerQueryType[] = [];

    for (const argument of NodeIdMapIterator.iterInvokeExpression(
        state.nodeIdMapCollection,
        XorNodeUtils.assertAsNodeKind<Ast.InvokeExpression>(xorNode, Ast.NodeKind.InvokeExpression),
    )) {
        // eslint-disable-next-line no-await-in-loop
        types.push(await inspectXor(state, argument, trace.id));
    }

    const result: ExternalType.ExternalInvocationTypeRequest = ExternalTypeUtils.invocationTypeRequest(
        endOfPath.identifierLiteral,
        types,
    );

    trace.exit();

    return result;
}
