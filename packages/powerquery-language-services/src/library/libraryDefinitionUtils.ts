// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    CompletionItemKind,
    MarkupKind,
    ParameterInformation,
    SignatureInformation,
} from "vscode-languageserver-types";
import {
    IdentifierUtils,
    KeywordUtils,
    ParsedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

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
        const definition: TLibraryDefinition | undefined = getDefinition(libraryDefinitions, request.identifierLiteral);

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
    identifierLiteral: string,
): TLibraryDefinition | undefined {
    const parsed: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(identifierLiteral, {
        context: ParsedIdentifier.IdentifierContext.Reference,
    });

    const identifiers: Set<string> = new Set(IdentifierUtils.getAllowedIdentifierSpellings(parsed));
    const lookupKey: string | undefined = IdentifierUtils.getNormalizedIdentifier(parsed);

    if (lookupKey !== undefined && parsed.isQuoted) {
        const canonical: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(
            IdentifierUtils.quoteIdentifier(lookupKey),
            { context: ParsedIdentifier.IdentifierContext.Reference },
        );

        for (const spelling of IdentifierUtils.getAllowedIdentifierSpellings(canonical)) {
            identifiers.add(spelling);
        }

        // A host can key a definition by its decoded name even when it cannot be written bare.
        // Keep ordinary quoted names distinct from bare hash intrinsics.
        if (!(lookupKey.startsWith("#") && KeywordUtils.isKeyword(lookupKey))) {
            identifiers.add(lookupKey);
        }
    }

    // Resolve aliases within each library so static definitions retain precedence.
    for (const identifier of identifiers) {
        const definition: TLibraryDefinition | undefined = libraryDefinitions.staticLibraryDefinitions.get(identifier);

        if (definition !== undefined) {
            return definition;
        }
    }

    const dynamicDefinitions: ReadonlyMap<string, TLibraryDefinition> = libraryDefinitions.dynamicLibraryDefinitions();

    for (const identifier of identifiers) {
        const definition: TLibraryDefinition | undefined = dynamicDefinitions.get(identifier);

        if (definition !== undefined) {
            return definition;
        }
    }

    return undefined;
}

export function getKeys(libraryDefinitions: LibraryDefinitions): ReadonlyArray<string> {
    return [
        ...libraryDefinitions.staticLibraryDefinitions.keys(),
        ...libraryDefinitions.dynamicLibraryDefinitions().keys(),
    ];
}

export function hasDefinition(libraryDefinitions: LibraryDefinitions, key: string): boolean {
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
