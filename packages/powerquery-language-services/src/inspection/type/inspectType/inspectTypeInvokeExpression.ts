// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { Assert, ResultUtils } from "@microsoft/powerquery-parser";
import { Ast, Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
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
import { unionExpressionOutcomes } from "./expressionTypeOutcomes";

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

    const result: Type.TPowerQueryType = await inspectCallable(state, xorNode, previousSiblingType, trace.id);

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

// Keep failure paths when calling a returned function: `f()()` can yield `7 | None` if `f()` yields a function or fails.
async function inspectCallable(
    state: InspectTypeState,
    xorNode: TXorNode,
    callable: Type.TPowerQueryType,
    correlationId: number,
): Promise<Type.TPowerQueryType> {
    if (TypeUtils.isAnyUnion(callable)) {
        const outcomes: Type.TPowerQueryType[] = callable.isNullable ? [Type.NoneInstance] : [];

        for (const member of callable.unionedTypePairs) {
            // eslint-disable-next-line no-await-in-loop
            outcomes.push(await inspectCallable(state, xorNode, member, correlationId));
        }

        return unionExpressionOutcomes(outcomes, state.traceManager, correlationId);
    }

    if (callable.kind !== Type.TypeKind.Any && callable.kind !== Type.TypeKind.Function) {
        return Type.NoneInstance;
    }

    if (callable.extendedKind !== Type.ExtendedTypeKind.DefinedFunction) {
        return Type.AnyInstance;
    }

    // An open argument list can still change while the user is typing.
    const args: CallOutcomes = XorNodeUtils.isAst(xorNode)
        ? await inspectDefinedArguments(state, xorNode, callable, correlationId)
        : SuccessfulCall;

    if (!args.canSucceed) {
        return Type.NoneInstance;
    }

    return args.mayError || callable.isNullable
        ? unionExpressionOutcomes([callable.returnType, Type.NoneInstance], state.traceManager, correlationId)
        : callable.returnType;
}

interface CallOutcomes {
    readonly canSucceed: boolean;
    readonly mayError: boolean;
}

const SuccessfulCall: CallOutcomes = { canSucceed: true, mayError: false };
const FailedCall: CallOutcomes = { canSucceed: false, mayError: true };

// Require a possible match for every argument: `((x as number) => 7)("bad")` cannot return `7`.
async function inspectDefinedArguments(
    state: InspectTypeState,
    xorNode: TXorNode,
    functionType: Type.DefinedFunction,
    correlationId: number,
): Promise<CallOutcomes> {
    const args: ReadonlyArray<TXorNode> = NodeIdMapIterator.iterInvokeExpression(state.nodeIdMapCollection, xorNode);
    const parameters: ReadonlyArray<Type.FunctionParameter> = functionType.parameters;

    // Omitted arguments are valid only when all remaining parameters are optional.
    if (
        args.length > parameters.length ||
        parameters.slice(args.length).some((parameter: Type.FunctionParameter) => !parameter.isOptional)
    ) {
        return FailedCall;
    }

    let mayError: boolean = false;

    for (const [index, argument] of args.entries()) {
        // eslint-disable-next-line no-await-in-loop
        const argumentType: Type.TPowerQueryType = await inspectXor(state, argument, correlationId);

        const match: CallOutcomes = matchParameter(argumentType, Assert.asDefined(parameters[index]));

        if (!match.canSucceed) {
            return FailedCall;
        }

        mayError ||= match.mayError;
    }

    return { canSucceed: true, mayError };
}

// A mixed argument can both match and fail: `if b then 1 else "bad"` can reach a number parameter or reject the call.
function matchParameter(argument: Type.TPowerQueryType, parameter: Type.FunctionParameter): CallOutcomes {
    const acceptsNull: boolean =
        parameter.type === Type.TypeKind.Null || parameter.type === Type.TypeKind.Any || parameter.isNullable;

    if (TypeUtils.isAnyUnion(argument)) {
        const outcomes: ReadonlyArray<CallOutcomes> = argument.unionedTypePairs.map((member: Type.TPowerQueryType) =>
            matchParameter(member, parameter),
        );

        return {
            canSucceed:
                (argument.isNullable && acceptsNull) || outcomes.some((outcome: CallOutcomes) => outcome.canSucceed),
            mayError:
                (argument.isNullable && !acceptsNull) || outcomes.some((outcome: CallOutcomes) => outcome.mayError),
        };
    }

    if (argument.kind === Type.TypeKind.Null) {
        return acceptsNull ? SuccessfulCall : FailedCall;
    }

    const canMatchNonNull: boolean = canMatchNonNullParameter(argument, parameter);

    return {
        canSucceed: canMatchNonNull || (argument.isNullable && acceptsNull),
        mayError: !canMatchNonNull || (argument.isNullable && !acceptsNull),
    };
}

// Test only the value path: an `n as nullable number` argument can match `x as number` when `n` is not null.
function canMatchNonNullParameter(argument: Type.TPowerQueryType, parameter: Type.FunctionParameter): boolean {
    if (argument.kind === Type.TypeKind.NotApplicable) {
        return false;
    }

    if (argument.kind === Type.TypeKind.None) {
        return false;
    }

    // Missing type information is not proof that the call must fail.
    if (argument.kind === Type.TypeKind.Unknown || parameter.type === Type.TypeKind.Unknown) {
        return true;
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
