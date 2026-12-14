// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { MarkupKind, ParameterInformation, SignatureInformation } from "vscode-languageserver-types";
import { Assert } from "@microsoft/powerquery-parser";
import { NormalizedIdentifier } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

import { ILibrary, LibraryDefinitionKind, LibraryFunction, LibraryParameter, TLibraryDefinition } from "./library";
import { LibraryDefinitionUtils } from ".";

export function getDefinition(library: ILibrary, key: NormalizedIdentifier): TLibraryDefinition | undefined {
    return LibraryDefinitionUtils.getDefinition(library.libraryDefinitions, key);
}

export function getDefinitionKeys(library: ILibrary): ReadonlyArray<NormalizedIdentifier> {
    return LibraryDefinitionUtils.getKeys(library.libraryDefinitions);
}

export function hasDefinition(library: ILibrary, key: NormalizedIdentifier): boolean {
    return LibraryDefinitionUtils.hasDefinition(library.libraryDefinitions, key);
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
