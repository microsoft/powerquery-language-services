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
        // An open argument list can still change while the user is typing.
        result =
            XorNodeUtils.isAst(xorNode) &&
            !(await canInvokeDefinedFunction(state, xorNode, previousSiblingType, trace.id))
                ? Type.NoneInstance
                : previousSiblingType.returnType;
    } else {
        result = Type.AnyInstance;
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

async function canInvokeDefinedFunction(
    state: InspectTypeState,
    xorNode: TXorNode,
    functionType: Type.DefinedFunction,
    correlationId: number,
): Promise<boolean> {
    const args: ReadonlyArray<TXorNode> = NodeIdMapIterator.iterInvokeExpression(state.nodeIdMapCollection, xorNode);
    const parameters: ReadonlyArray<Type.FunctionParameter> = functionType.parameters;

    // Omitted arguments are valid only when all remaining parameters are optional.
    if (
        args.length > parameters.length ||
        parameters.slice(args.length).some((parameter: Type.FunctionParameter) => !parameter.isOptional)
    ) {
        return false;
    }

    for (const [index, argument] of args.entries()) {
        // eslint-disable-next-line no-await-in-loop
        const argumentType: Type.TPowerQueryType = await inspectXor(state, argument, correlationId);

        if (!canMatchParameter(argumentType, Assert.asDefined(parameters[index]))) {
            return false;
        }
    }

    return true;
}

// Unlike diagnostic compatibility, inference only rejects a call when no argument alternative can succeed.
function canMatchParameter(argument: Type.TPowerQueryType, parameter: Type.FunctionParameter): boolean {
    if (argument.kind === Type.TypeKind.NotApplicable) {
        return false;
    }

    const argumentCanBeNull: boolean = argument.isNullable || argument.kind === Type.TypeKind.Null;

    // A nullable None still has a null path, even though its other path fails.
    if (
        argumentCanBeNull &&
        (parameter.type === Type.TypeKind.Null || parameter.type === Type.TypeKind.Any || parameter.isNullable)
    ) {
        return true;
    }

    if (argument.kind === Type.TypeKind.None) {
        return false;
    }

    // Missing type information is not proof that the call must fail.
    if (argument.kind === Type.TypeKind.Unknown || parameter.type === Type.TypeKind.Unknown) {
        return true;
    }

    // One compatible alternative is enough for the call to have a possible return value.
    if (argument.extendedKind === Type.ExtendedTypeKind.AnyUnion) {
        return argument.unionedTypePairs.some((type: Type.TPowerQueryType) => canMatchParameter(type, parameter));
    }

    if (argument.kind === Type.TypeKind.Null) {
        return false;
    }

    switch (parameter.type) {
        case Type.TypeKind.None:
        case Type.TypeKind.NotApplicable:
            return false;

        case Type.TypeKind.Null:
            return argument.kind === Type.TypeKind.Any;

        default:
            return (
                parameter.type === undefined ||
                parameter.type === Type.TypeKind.Any ||
                parameter.type === Type.TypeKind.AnyNonNull ||
                argument.kind === Type.TypeKind.Any ||
                argument.kind === Type.TypeKind.AnyNonNull ||
                argument.kind === parameter.type
            );
    }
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
