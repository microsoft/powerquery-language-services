// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    CompletionItemKind,
    MarkupKind,
    ParameterInformation,
    SignatureInformation,
} from "vscode-languageserver-types";
import { NormalizedIdentifier, Type } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Assert } from "@microsoft/powerquery-parser";

import { ExternalTypeRequestKind, TExternalTypeRequest, TExternalTypeResolverFn } from "../externalType/externalType";
import {
    LibraryConstant,
    LibraryDefinitionKind,
    LibraryDefinitions,
    LibraryFunction,
    LibraryParameter,
    LibraryType,
    TLibraryDefinition,
} from "./library";

export function assertAsConstant(definition: TLibraryDefinition | undefined): LibraryConstant {
    assertIsConstant(definition);

    return definition;
}

export function assertAsFunction(definition: TLibraryDefinition | undefined): LibraryFunction {
    assertIsFunction(definition);

    return definition;
}

export function assertAsType(definition: TLibraryDefinition | undefined): LibraryType {
    assertIsType(definition);

    return definition;
}

export function assertIsConstant(definition: TLibraryDefinition | undefined): asserts definition is LibraryConstant {
    if (!isConstant(definition)) {
        throw new Error(`expected definition to be ${LibraryDefinitionKind.Constant}`);
    }
}

export function assertIsFunction(definition: TLibraryDefinition | undefined): asserts definition is LibraryFunction {
    if (!isFunction(definition)) {
        throw new Error(`expected definition to be ${LibraryDefinitionKind.Function}`);
    }
}

export function assertIsType(definition: TLibraryDefinition | undefined): asserts definition is LibraryType {
    if (!isType(definition)) {
        throw new Error(`expected definition to be ${LibraryDefinitionKind.Type}`);
    }
}

export function constantDefinition(
    label: string,
    description: string,
    asType: Type.TPowerQueryType,
    completionItemKind: CompletionItemKind,
): LibraryConstant {
    return {
        kind: LibraryDefinitionKind.Constant,
        asPowerQueryType: asType,
        completionItemKind,
        description,
        label,
    };
}

export function externalTypeResolver(libraryDefinitions: LibraryDefinitions): TExternalTypeResolverFn {
    return (request: TExternalTypeRequest): Type.TPowerQueryType | undefined => {
        const definition: TLibraryDefinition | undefined = getDefinition(libraryDefinitions, request.identifierKey);

        if (definition === undefined) {
            return undefined;
        }

        const asPowerQueryType: Type.TPowerQueryType = definition.asPowerQueryType;

        // For value requests, return the type as-is (the function signature)
        if (request.kind !== ExternalTypeRequestKind.Invocation) {
            return asPowerQueryType;
        }

        // For invocation requests, extract the return type from the function

        // If it's a DefinedFunction, return its return type
        if (asPowerQueryType.extendedKind === Type.ExtendedTypeKind.DefinedFunction) {
            return asPowerQueryType.returnType;
        }

        // For non-DefinedFunction types (e.g., generic Function), we can't know the return type
        return Type.AnyInstance;
    };
}

export function functionDefinition(
    label: string,
    description: string,
    asType: Type.TPowerQueryType,
    completionItemKind: CompletionItemKind,
    parameters: ReadonlyArray<LibraryParameter>,
): LibraryFunction {
    return {
        kind: LibraryDefinitionKind.Function,
        asPowerQueryType: asType,
        completionItemKind,
        description,
        label,
        parameters,
    };
}

export function getDefinition(
    libraryDefinitions: LibraryDefinitions,
    key: NormalizedIdentifier,
): TLibraryDefinition | undefined {
    return (
        libraryDefinitions.staticLibraryDefinitions.get(key) ?? libraryDefinitions.dynamicLibraryDefinitions().get(key)
    );
}

export function getKeys(libraryDefinitions: LibraryDefinitions): ReadonlyArray<NormalizedIdentifier> {
    return [
        ...libraryDefinitions.staticLibraryDefinitions.keys(),
        ...libraryDefinitions.dynamicLibraryDefinitions().keys(),
    ];
}

export function hasDefinition(libraryDefinitions: LibraryDefinitions, key: NormalizedIdentifier): boolean {
    return getDefinition(libraryDefinitions, key) !== undefined;
}

export function isConstant(definition: TLibraryDefinition | undefined): definition is LibraryConstant {
    return definition?.kind === LibraryDefinitionKind.Constant;
}

export function isFunction(definition: TLibraryDefinition | undefined): definition is LibraryFunction {
    return definition?.kind === LibraryDefinitionKind.Function;
}

export function isType(definition: TLibraryDefinition | undefined): definition is LibraryType {
    return definition?.kind === LibraryDefinitionKind.Type;
}

export function nameOf(kind: LibraryDefinitionKind): string {
    switch (kind) {
        case LibraryDefinitionKind.Function:
            return "library function";

        case LibraryDefinitionKind.Constant:
            return "library constant";

        case LibraryDefinitionKind.Type:
            return "library type";

        default:
            throw Assert.isNever(kind);
    }
}

export function signatureInformation(libraryFunctionSignature: LibraryFunction): SignatureInformation {
    return {
        label: libraryFunctionSignature.label,
        documentation: libraryFunctionSignature.description,
        parameters: libraryFunctionSignature.parameters.map(parameterInformation),
    };
}

export function parameterInformation(libraryParameter: LibraryParameter): ParameterInformation {
    return {
        label: libraryParameter.label,
        documentation: libraryParameter.documentation
            ? { kind: MarkupKind.Markdown, value: libraryParameter.documentation }
            : undefined,
    };
}
