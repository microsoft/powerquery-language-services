// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Assert, CommonError, Result, ResultUtils } from "@microsoft/powerquery-parser";
import { Hover, MarkupKind, SignatureHelp, SignatureInformation } from "vscode-languageserver-types";
import {
    NormalizedIdentifier,
    ParsedIdentifier,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Trace } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import {
    AutocompleteItemProviderContext,
    HoverProviderContext,
    ILibraryProvider,
    SignatureProviderContext,
} from "./commonTypes";
import { Library, LibraryDefinitionUtils, LibraryKeyUtils, LibraryUtils } from "../library";
import { AutocompleteItemUtils } from "../inspection";
import { Inspection } from "..";
import { ProviderTraceConstant } from "../trace";

export class LibraryProvider implements ILibraryProvider {
    public readonly library: Library.ILibrary;
    protected readonly locale: string;
    private readonly signatureByDefinition: WeakMap<Library.LibraryFunction, SignatureInformation> = new WeakMap();

    constructor(library: Library.ILibrary, locale: string) {
        this.library = library;
        this.locale = locale;
    }

    public async getAutocompleteItems(
        context: AutocompleteItemProviderContext,
    ): Promise<Result<Inspection.AutocompleteItem[] | undefined, CommonError.CommonError>> {
        // eslint-disable-next-line require-await
        return await ResultUtils.ensureResultAsync(async () => {
            const trace: Trace = context.traceManager.entry(
                ProviderTraceConstant.LibrarySymbolProvider,
                this.getAutocompleteItems.name,
                context.initialCorrelationId,
            );

            context.cancellationToken?.throwIfCancelled();

            if (!context.text || !context.range) {
                trace.exit({ invalidContext: true });

                return undefined;
            }

            const autocompleteItems: Inspection.AutocompleteItem[] = [];

            const contextText: string | undefined = AutocompleteItemUtils.identifierMatchText(
                context.text,
                ParsedIdentifier.IdentifierContext.Reference,
            );

            for (const [label, definition] of this.library.libraryDefinitions.staticLibraryDefinitions.entries()) {
                autocompleteItems.push(AutocompleteItemUtils.fromLibraryDefinition(label, definition, contextText));
            }

            for (const [label, definition] of this.library.libraryDefinitions.dynamicLibraryDefinitions().entries()) {
                autocompleteItems.push(AutocompleteItemUtils.fromLibraryDefinition(label, definition, contextText));
            }

            trace.exit();

            return autocompleteItems;
        }, this.locale);
    }

    public async getHover(context: HoverProviderContext): Promise<Result<Hover | undefined, CommonError.CommonError>> {
        // eslint-disable-next-line require-await
        return await ResultUtils.ensureResultAsync(async () => {
            const trace: Trace = context.traceManager.entry(
                ProviderTraceConstant.LibrarySymbolProvider,
                this.getHover.name,
                context.initialCorrelationId,
            );

            context.cancellationToken?.throwIfCancelled();

            if (!context.identifier) {
                trace.exit({ invalidContext: true });

                return undefined;
            }

            const identifierLiteral: string = context.identifier.literal;

            const key: NormalizedIdentifier | undefined = LibraryKeyUtils.fromSource(context.referenceSpelling);

            const definition: Library.TLibraryDefinition | undefined =
                key === undefined ? undefined : LibraryUtils.getDefinition(this.library, key);

            if (definition === undefined) {
                trace.exit({ invalidContext: true });

                return undefined;
            }

            const definitionText: string = LibraryProvider.getDefinitionKindText(definition.kind);

            const definitionTypeText: string = TypeUtils.nameOf(
                definition.asPowerQueryType,
                context.traceManager,
                trace.id,
            );

            context.cancellationToken?.throwIfCancelled();

            const hover: Hover = {
                contents: {
                    kind: MarkupKind.PlainText,
                    language: "powerquery",
                    value: `[${definitionText}] ${identifierLiteral}: ${definitionTypeText}`,
                },
                range: undefined,
            };

            trace.exit();

            return hover;
        }, this.locale);
    }

    public async getSignatureHelp(
        context: SignatureProviderContext,
    ): Promise<Result<SignatureHelp | undefined, CommonError.CommonError>> {
        // eslint-disable-next-line require-await
        return await ResultUtils.ensureResultAsync(async () => {
            const trace: Trace = context.traceManager.entry(
                ProviderTraceConstant.LibrarySymbolProvider,
                this.getSignatureHelp.name,
                context.initialCorrelationId,
            );

            context.cancellationToken?.throwIfCancelled();

            if (!context.functionName) {
                trace.exit({ invalidContext: true });

                return undefined;
            }

            const key: NormalizedIdentifier | undefined = LibraryKeyUtils.fromSource(context.functionName);

            const definition: Library.TLibraryDefinition | undefined =
                key === undefined ? undefined : LibraryUtils.getDefinition(this.library, key);

            if (!LibraryDefinitionUtils.isFunction(definition)) {
                trace.exit({ invalidContext: true });

                return undefined;
            }

            const result: SignatureHelp = {
                activeParameter: context.argumentOrdinal ?? 0,
                activeSignature: 0,
                signatures: [this.getOrCreateSignatureInformation(definition)],
            };

            trace.exit();

            return result;
        }, this.locale);
    }

    private static getDefinitionKindText(kind: Library.LibraryDefinitionKind): string {
        switch (kind) {
            case Library.LibraryDefinitionKind.Function:
                return "library function";

            case Library.LibraryDefinitionKind.Constant:
                return "library constant";

            case Library.LibraryDefinitionKind.Type:
                return "library type";

            default:
                throw Assert.isNever(kind);
        }
    }

    private getOrCreateSignatureInformation(definition: Library.LibraryFunction): SignatureInformation {
        const cached: SignatureInformation | undefined = this.signatureByDefinition.get(definition);

        if (cached !== undefined) {
            return cached;
        }

        const signature: SignatureInformation = LibraryUtils.signatureInformation(definition);
        this.signatureByDefinition.set(definition, signature);

        return signature;
    }
}
