// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    Constant,
    ConstantUtils,
    IdentifierUtils,
    NormalizedIdentifier,
    Type,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Result, ResultUtils } from "@microsoft/powerquery-parser";
import { NoOpTraceManagerInstance } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { DefaultTemplates, ILocalizationTemplates } from "../localization/templates";
import { ExternalType, ExternalTypeUtils } from "../externalType";
import { Library, LibraryDefinitionUtils } from "../library";
import { LibrarySymbol, LibrarySymbolFunctionParameter } from "./librarySymbol";
import { CompletionItemKind } from "../commonTypes";
import { Localization } from "../localization/localization";

// Created when non-zero conversion errors occur.
export interface IncompleteLibrary {
    readonly library: Library.ILibrary;
    readonly failedLibrarySymbolConversions: ReadonlyArray<FailedLibrarySymbolConversion>;
}

export interface IncompleteLibraryDefinitions {
    readonly libraryDefinitions: Library.LibraryDefinitionMap;
    readonly failedLibrarySymbolConversions: ReadonlyArray<FailedLibrarySymbolConversion>;
}

export type FailedLibrarySymbolConversion =
    | FailedLibrarySymbolParameterConversion
    | {
          readonly librarySymbol: LibrarySymbol;
          readonly kind:
              FailedLibrarySymbolConversionKind.CompletionItemKind | FailedLibrarySymbolConversionKind.PrimitiveType;
      };

export interface FailedLibrarySymbolParameterConversion {
    readonly librarySymbol: LibrarySymbol;
    readonly kind: FailedLibrarySymbolConversionKind.Parameter;
    readonly index: number;
}

export enum FailedLibrarySymbolConversionKind {
    CompletionItemKind = "CompletionItemKind",
    Parameter = "Parameter",
    PrimitiveType = "PrimitiveType",
}

/**
    Always returns a library, even if there are failed library symbol conversions.
    An Ok result indicates that all library symbols were successfully converted.
    An Error result indicates that some library symbols failed to convert.
*/
export function createLibrary(
    librarySymbols: ReadonlyArray<LibrarySymbol>,
    dynamicLibraryDefinitions: () => Library.LibraryDefinitionMap,
    externalTypeResolverFn: ExternalType.TExternalTypeResolverFn | undefined,
    templates: ILocalizationTemplates = DefaultTemplates,
): Result<Library.ILibrary, IncompleteLibrary> {
    const libraryDefinitionsResult: Result<Library.LibraryDefinitionMap, IncompleteLibraryDefinitions> =
        createLibraryDefinitions(librarySymbols, templates);

    let staticLibraryDefinitions: Library.LibraryDefinitionMap;
    let failedLibrarySymbolConversions: ReadonlyArray<FailedLibrarySymbolConversion>;

    if (ResultUtils.isOk(libraryDefinitionsResult)) {
        staticLibraryDefinitions = libraryDefinitionsResult.value;
        failedLibrarySymbolConversions = [];
    } else {
        staticLibraryDefinitions = libraryDefinitionsResult.error.libraryDefinitions;
        failedLibrarySymbolConversions = libraryDefinitionsResult.error.failedLibrarySymbolConversions;
    }

    const libraryDefinitions: Library.LibraryDefinitions = {
        dynamicLibraryDefinitions,
        staticLibraryDefinitions,
    };

    const definitionResolverFn: ExternalType.TExternalTypeResolverFn =
        LibraryDefinitionUtils.externalTypeResolver(libraryDefinitions);

    const library: Library.ILibrary = {
        externalTypeResolver: externalTypeResolverFn
            ? ExternalTypeUtils.composeExternalTypeResolvers(externalTypeResolverFn, definitionResolverFn)
            : definitionResolverFn,
        libraryDefinitions,
    };

    if (failedLibrarySymbolConversions.length > 0) {
        return ResultUtils.error({
            library,
            failedLibrarySymbolConversions,
        });
    } else {
        return ResultUtils.ok(library);
    }
}

export function createLibraryDefinition(
    librarySymbol: LibrarySymbol,
    templates: ILocalizationTemplates = DefaultTemplates,
): Result<Library.TLibraryDefinition, FailedLibrarySymbolConversion> {
    const primitiveType: Type.TPrimitiveType | undefined = stringToPrimitiveType(librarySymbol.type);

    const completionItemKind: CompletionItemKind | undefined = numberToCompletionItemKind(
        librarySymbol.completionItemKind,
    );

    if (primitiveType === undefined) {
        return ResultUtils.error({ librarySymbol, kind: FailedLibrarySymbolConversionKind.PrimitiveType });
    }

    if (completionItemKind === undefined) {
        return ResultUtils.error({ librarySymbol, kind: FailedLibrarySymbolConversionKind.CompletionItemKind });
    }

    const label: string = librarySymbol.name;
    const description: string = librarySymbol.documentation?.description ?? "No description available";

    if (primitiveType.kind === Type.TypeKind.Type) {
        return ResultUtils.ok({
            kind: Library.LibraryDefinitionKind.Type,
            label,
            description,
            asPowerQueryType: primitiveType,
            completionItemKind,
        });
    } else if (!librarySymbol.functionParameters) {
        return ResultUtils.ok(
            LibraryDefinitionUtils.constantDefinition(label, description, primitiveType, completionItemKind),
        );
    }

    const functionParameters: Type.FunctionParameter[] = [];
    const parameters: Library.LibraryParameter[] = [];

    for (const [index, parameter] of librarySymbol.functionParameters.entries()) {
        const parameterType: Type.TPrimitiveType | undefined = stringToPrimitiveType(parameter.type);

        if (parameterType === undefined) {
            return ResultUtils.error({ librarySymbol, kind: FailedLibrarySymbolConversionKind.Parameter, index });
        }

        const isOptional: boolean = !parameter.isRequired;

        functionParameters.push({
            isNullable: parameterType.isNullable,
            isOptional,
            type: parameterType.kind,
            nameLiteral: parameter.name,
        });

        parameters.push({
            isNullable: parameterType.isNullable,
            isOptional,
            label: parameter.name,
            documentation: buildParameterDocumentation(parameter, templates),
            typeKind: parameterType.kind,
        });
    }

    const definedFunction: Type.DefinedFunction = TypeUtils.definedFunction(false, functionParameters, primitiveType);

    return ResultUtils.ok(
        LibraryDefinitionUtils.functionDefinition(
            TypeUtils.nameOf(definedFunction, NoOpTraceManagerInstance, undefined),
            description,
            definedFunction,
            completionItemKind,
            parameters,
        ),
    );
}

export function createLibraryDefinitions(
    librarySymbols: ReadonlyArray<LibrarySymbol>,
    templates: ILocalizationTemplates = DefaultTemplates,
): Result<Library.LibraryDefinitionMap, IncompleteLibraryDefinitions> {
    const libraryDefinitions: Map<NormalizedIdentifier, Library.TLibraryDefinition> = new Map();
    const failedLibrarySymbolConversions: FailedLibrarySymbolConversion[] = [];

    for (const librarySymbol of librarySymbols) {
        const libraryDefinitionResult: Result<Library.TLibraryDefinition, FailedLibrarySymbolConversion> =
            createLibraryDefinition(librarySymbol, templates);

        if (ResultUtils.isOk(libraryDefinitionResult)) {
            libraryDefinitions.set(IdentifierUtils.fromDecodedName(librarySymbol.name), libraryDefinitionResult.value);
        } else {
            failedLibrarySymbolConversions.push(libraryDefinitionResult.error);
        }
    }

    if (failedLibrarySymbolConversions.length === 0) {
        return ResultUtils.ok(libraryDefinitions);
    } else {
        return ResultUtils.error({
            libraryDefinitions,
            failedLibrarySymbolConversions,
        });
    }
}

function buildParameterDocumentation(
    parameter: LibrarySymbolFunctionParameter,
    templates: ILocalizationTemplates,
): string | undefined {
    const parts: string[] = [];

    if (parameter.caption) {
        parts.push(`**${parameter.caption}**`);
    }

    if (parameter.description) {
        parts.push(parameter.description);
    }

    if (parameter.defaultValue !== null && parameter.defaultValue !== undefined) {
        parts.push(Localization.parameterDocumentation_default(templates, String(parameter.defaultValue)));
    }

    if (parameter.allowedValues && parameter.allowedValues.length > 0) {
        parts.push(
            Localization.parameterDocumentation_allowedValues(
                templates,
                parameter.allowedValues.map((v: string | number) => `\`${v}\``).join(", "),
            ),
        );
    }

    if (parameter.sampleValues && parameter.sampleValues.length > 0) {
        parts.push(
            Localization.parameterDocumentation_sampleValues(
                templates,
                parameter.sampleValues.map((v: string | number) => `\`${v}\``).join(", "),
            ),
        );
    }

    // Only include type info when there's other documentation content,
    // since the type is already visible in the signature label.
    if (parts.length > 0 && parameter.type) {
        parts.push(Localization.parameterDocumentation_type(templates, parameter.type));
    }

    return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function numberToCompletionItemKind(variant: number): CompletionItemKind | undefined {
    switch (variant) {
        case CompletionItemKind.Constant:
        case CompletionItemKind.Constructor:
        case CompletionItemKind.Enum:
        case CompletionItemKind.EnumMember:
        case CompletionItemKind.Event:
        case CompletionItemKind.Field:
        case CompletionItemKind.File:
        case CompletionItemKind.Folder:
        case CompletionItemKind.Function:
        case CompletionItemKind.Interface:
        case CompletionItemKind.Keyword:
        case CompletionItemKind.Method:
        case CompletionItemKind.Module:
        case CompletionItemKind.Operator:
        case CompletionItemKind.Property:
        case CompletionItemKind.Reference:
        case CompletionItemKind.Snippet:
        case CompletionItemKind.Struct:
        case CompletionItemKind.Text:
        case CompletionItemKind.TypeParameter:
        case CompletionItemKind.Unit:
        case CompletionItemKind.Value:
        case CompletionItemKind.Variable:
            return variant;

        default:
            return undefined;
    }
}

// Depending on which path we took to generate the symbols parameters that are lists will have one of two forms:
// 1. `list`
// 2. `list {$typeKind}`
// To make my life easier I'm going to allow both forms at this layer,
// and then normalize both forms to `list`.
function stringToPrimitiveType(text: string): Type.TPrimitiveType | undefined {
    const split: ReadonlyArray<string> = text.split(" ");

    let isNullable: boolean;
    let typeKind: Type.TypeKind | undefined;

    switch (split.length) {
        case 0:
            return undefined;

        case 1: {
            isNullable = false;
            typeKind = stringToTypeKind(text);
            break;
        }

        // Either `nullable $typeKind` or `list {$typeKind}`
        case 2: {
            const first: string = split[0];

            if (first === Constant.LanguageConstant.Nullable) {
                isNullable = true;
                typeKind = stringToTypeKind(split[1]);

                break;
            } else if (first === Constant.PrimitiveTypeConstant.List) {
                isNullable = false;
                typeKind = Type.TypeKind.List;

                break;
            } else {
                return undefined;
            }
        }

        // `nullable list {$typeKind}`
        case 3: {
            if (split[0] !== Constant.LanguageConstant.Nullable || split[1] !== Constant.PrimitiveTypeConstant.List) {
                return undefined;
            }

            isNullable = true;
            typeKind = Type.TypeKind.List;

            break;
        }

        default:
            return undefined;
    }

    return typeKind ? TypeUtils.primitiveType(isNullable, typeKind) : undefined;
}

function stringToTypeKind(text: string): Type.TypeKind | undefined {
    return ConstantUtils.isPrimitiveTypeConstant(text)
        ? TypeUtils.typeKindFromPrimitiveTypeConstantKind(text)
        : undefined;
}
