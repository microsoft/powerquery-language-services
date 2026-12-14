// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Assert, ResultUtils } from "@microsoft/powerquery-parser";
import {
    IdentifierUtils,
    NormalizedIdentifier,
    Type,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { expect } from "chai";
import { NoOpTraceManagerInstance } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import {
    AnalysisSettings,
    CompletionItemKind,
    Diagnostic,
    ExternalType,
    Inspection,
    InspectionSettings,
    Library,
    LibraryDefinitionUtils,
    LibraryKeyUtils,
    SignatureHelp,
} from "../src";
import { TestConstants, TestUtils } from ".";
import { LibraryProvider } from "../src/providers/libraryProvider";

// [Owner("amv146")]
describe("Library identifier lookup", () => {
    const numberDefinition: Library.TLibraryDefinition = LibraryDefinitionUtils.constantDefinition(
        "number",
        "A numeric query",
        Type.NumberInstance,
        CompletionItemKind.Constant,
    );

    const textDefinition: Library.TLibraryDefinition = LibraryDefinitionUtils.constantDefinition(
        "text",
        "A text query",
        Type.TextInstance,
        CompletionItemKind.Constant,
    );

    it("decodes inclusive references once and rejects malformed escapes", () => {
        expect(LibraryKeyUtils.fromSource('@#"A#(0042)"')).to.equal(IdentifierUtils.fromDecodedName("AB"));
        expect(LibraryKeyUtils.fromSource('#"A#(#)(0042)"')).to.equal(IdentifierUtils.fromDecodedName("A#(0042)"));
        expect(LibraryKeyUtils.fromSource('#"A#(invalid)"')).to.be.undefined;
    });

    for (const source of ["static", "dynamic"]) {
        it(`looks up decoded names in the ${source} library`, () => {
            const definitions: Library.LibraryDefinitionMap = new Map([
                [IdentifierUtils.fromDecodedName("Query1"), numberDefinition],
                [IdentifierUtils.fromDecodedName('#"Query1"'), textDefinition],
                [IdentifierUtils.fromDecodedName("let"), numberDefinition],
                [IdentifierUtils.fromDecodedName('#"Literal"'), textDefinition],
            ]);

            const library: Library.ILibrary = createLibrary(source === "static" ? definitions : new Map(), () =>
                source === "dynamic" ? definitions : new Map(),
            );

            expect(
                LibraryDefinitionUtils.hasDefinition(
                    library.libraryDefinitions,
                    IdentifierUtils.fromDecodedName("let"),
                ),
            ).to.equal(true);

            expect(
                LibraryDefinitionUtils.hasDefinition(
                    library.libraryDefinitions,
                    IdentifierUtils.fromDecodedName('#"let"'),
                ),
            ).to.equal(false);

            expect(
                LibraryDefinitionUtils.hasDefinition(
                    library.libraryDefinitions,
                    IdentifierUtils.fromDecodedName('#"Literal"'),
                ),
            ).to.equal(true);

            expect(lookup(library, "Query1")).to.equal(numberDefinition);

            expect(lookup(library, '#"Query1"')).to.equal(numberDefinition);

            expect(lookup(library, '#"#""Query1"""')).to.equal(textDefinition);
        });
    }

    it("prefers a static definition over a dynamic definition with the same key", () => {
        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("Query1"), numberDefinition]]),
            () => new Map([[IdentifierUtils.fromDecodedName("Query1"), textDefinition]]),
        );

        expect(lookup(library, "Query1")).to.equal(numberDefinition);
    });

    it("observes updated dynamic definitions when resolving an alias", () => {
        let definitions: Library.LibraryDefinitionMap = new Map([
            [IdentifierUtils.fromDecodedName("Query1"), numberDefinition],
        ]);

        const library: Library.ILibrary = createLibrary(new Map(), () => definitions);

        expect(lookup(library, "Query1")).to.equal(numberDefinition);

        definitions = new Map([[IdentifierUtils.fromDecodedName("Query1"), textDefinition]]);

        expect(lookup(library, "Query1")).to.equal(textDefinition);
    });

    it("infers distinct types for an ordinary name and a quoted-looking raw name", async () => {
        const library: Library.ILibrary = createLibrary(
            new Map([
                [IdentifierUtils.fromDecodedName("Query1"), numberDefinition],
                [IdentifierUtils.fromDecodedName('#"Query1"'), textDefinition],
            ]),
        );

        const settings: InspectionSettings = analysisSettings(library).inspectionSettings;
        await TestUtils.assertEqualRootType({ text: '#"Query1"', expected: Type.NumberInstance, settings });
        await TestUtils.assertEqualRootType({ text: '#"#""Query1"""', expected: Type.TextInstance, settings });
    });

    it("sends the decoded keyword to a direct resolver for values, calls, and validation", async () => {
        const library: Library.ILibrary = {
            ...TestConstants.EmptyLibrary,
            externalTypeResolver: (request: ExternalType.TExternalTypeRequest) => {
                if (request.identifierKey !== "let") {
                    return undefined;
                }

                return request.kind === ExternalType.ExternalTypeRequestKind.Value
                    ? Type.FunctionInstance
                    : Type.NumberInstance;
            },
        };

        const settings: AnalysisSettings = analysisSettings(library);
        const text: string = 'let f = @#"l#(0065)t" in f()';

        await TestUtils.assertEqualRootType({
            text,
            expected: Type.NumberInstance,
            settings: settings.inspectionSettings,
        });

        expect(
            await TestUtils.assertValidateDiagnostics({
                text,
                analysisSettings: settings,
                validationSettings: { ...TestConstants.SimpleLibraryValidateAllSettings, library },
            }),
        ).to.be.empty;
    });

    it("accepts known bare hash keywords and respects case", () => {
        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("#date"), numberDefinition]]),
            () =>
                new Map([
                    [IdentifierUtils.fromDecodedName("#unknown"), textDefinition],
                    [IdentifierUtils.fromDecodedName("Query1"), textDefinition],
                ]),
        );

        expect(lookup(library, "#date")).to.equal(numberDefinition);

        expect(LibraryKeyUtils.fromSource("#unknown")).to.be.undefined;

        expect(lookup(library, '#"#unknown"')).to.equal(textDefinition);

        expect(lookup(library, "query1")).to.equal(undefined);
    });

    for (const [key, reference] of [
        ["Query1", '#"Query1"'],
        ["let", '#"let"'],
        ["null", '#"null"'],
        ["AB", '#"A#(0042)"'],
        ["#date", '#"#date"'],
    ]) {
        it(`infers and hovers ${key} referenced as ${reference}`, async () => {
            const library: Library.ILibrary = createLibrary(
                new Map(),
                () => new Map([[IdentifierUtils.fromDecodedName(key), numberDefinition]]),
            );

            const settings: AnalysisSettings = analysisSettings(library);

            await TestUtils.assertEqualRootType({
                text: reference,
                expected: Type.NumberInstance,
                settings: settings.inspectionSettings,
            });

            await TestUtils.assertEqualHoverAnalysis({
                textWithPipe: `${reference}|`,
                expected: `[library constant] ${reference}: number`,
                analysisSettings: settings,
            });
        });
    }

    it("resolves equivalent selectors against normalized host record keys", async () => {
        const record: Library.TLibraryDefinition = LibraryDefinitionUtils.constantDefinition(
            "ExternalRecord",
            "",
            TypeUtils.definedRecord(
                false,
                new Map([[IdentifierUtils.fromDecodedName("AB"), { type: Type.NumberInstance }]]),
                false,
            ),
            CompletionItemKind.Constant,
        );

        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("ExternalRecord"), record]]),
        );

        const settings: AnalysisSettings = analysisSettings(library);

        await TestUtils.assertEqualRootType({
            text: 'ExternalRecord[#"A#(0042)"]',
            expected: Type.NumberInstance,
            settings: settings.inspectionSettings,
        });

        await TestUtils.assertEqualRootType({
            text: "ExternalRecord[[AB]][AB]",
            expected: Type.NumberInstance,
            settings: settings.inspectionSettings,
        });
    });

    it("formats normalized host field names in both the completion label and replacement", async () => {
        const record: Library.TLibraryDefinition = LibraryDefinitionUtils.constantDefinition(
            "ExternalRecord",
            "",
            TypeUtils.definedRecord(
                false,
                new Map<NormalizedIdentifier, Type.Field>([
                    [IdentifierUtils.fromDecodedName(".0"), { type: Type.NumberInstance }],
                    [IdentifierUtils.fromDecodedName("z"), { type: Type.NumberInstance }],
                    [IdentifierUtils.fromDecodedName('#"z"'), { type: Type.TextInstance, sourceSpelling: '#"z"' }],
                ]),
                false,
            ),
            CompletionItemKind.Constant,
        );

        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("ExternalRecord"), record]]),
        );

        const completions: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: "ExternalRecord[z|]",
            analysisSettings: analysisSettings(library),
        });

        expect(
            completions?.find((item: Inspection.AutocompleteItem) => item.label === '#".0"')?.textEdit,
        ).to.have.property("newText", '#".0"');

        expect(completions?.some((item: Inspection.AutocompleteItem) => item.label === "z")).to.equal(true);

        expect(
            completions?.find((item: Inspection.AutocompleteItem) => item.powerQueryType.kind === Type.TypeKind.Text)
                ?.textEdit,
        ).to.have.property("newText", '#"#(#)""z"""');
    });

    it("ranks scope completions by normalized key while inserting original spelling", async () => {
        const spelling: string = '#"A#(0042)C"';

        const completions: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: `let ${spelling} = 1, ABX = 2 in ABC|`,
            analysisSettings: analysisSettings(createLibrary(new Map())),
        });

        const completion: Inspection.AutocompleteItem | undefined = completions?.find(
            (item: Inspection.AutocompleteItem) => item.label === spelling,
        );

        expect(completion?.jaroWinklerScore).to.equal(1);
        expect(completion?.textEdit).to.have.property("newText", spelling);
        expect(completion?.powerQueryType.kind).to.equal(Type.TypeKind.Number);
    });

    for (const selector of ["Customer", '#"Cust#(006F)mer"']) {
        it(`ranks an exact field name above a similar name for ${selector}`, async () => {
            const completions: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
                textWithPipe: `[#"Customer" = 1, Customers = 2][${selector}|]`,
                analysisSettings: analysisSettings(createLibrary(new Map())),
            });

            const exact: Inspection.AutocompleteItem | undefined = completions?.find(
                (item: Inspection.AutocompleteItem) => item.label === '#"Customer"',
            );

            const similar: Inspection.AutocompleteItem | undefined = completions?.find(
                (item: Inspection.AutocompleteItem) => item.label === "Customers",
            );

            expect(exact?.jaroWinklerScore).to.equal(1);
            expect(similar?.jaroWinklerScore).to.be.lessThan(1);
            expect(exact?.textEdit).to.have.property("newText", '#"Customer"');
        });
    }

    for (const spelling of ['#""', '#"?"']) {
        for (const textWithPipe of [
            `let ${spelling} = 1, ab = 2 in ${spelling}|`,
            `[${spelling} = 1, ab = 2][${spelling}|]`,
        ]) {
            it(`ranks the exact short name first for ${textWithPipe}`, async () => {
                const completions: Inspection.AutocompleteItem[] | undefined =
                    await TestUtils.assertAutocompleteAnalysis({
                        textWithPipe,
                        analysisSettings: analysisSettings(createLibrary(new Map())),
                    });

                const exact: Inspection.AutocompleteItem | undefined = completions?.find(
                    (item: Inspection.AutocompleteItem) => item.label === spelling,
                );

                const unrelated: Inspection.AutocompleteItem | undefined = completions?.find(
                    (item: Inspection.AutocompleteItem) => item.label === "ab",
                );

                expect(exact?.jaroWinklerScore).to.equal(1);
                expect(unrelated?.jaroWinklerScore).to.be.lessThan(1);
            });
        }
    }

    it("preserves a record field's original spelling through projection and completion", async () => {
        const spelling: string = '#"A#(0042)"';

        const completions: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: `let r = [${spelling} = 1], p = r[[AB]] in p[A|]`,
            analysisSettings: analysisSettings(createLibrary(new Map())),
        });

        const completion: Inspection.AutocompleteItem | undefined = completions?.find(
            (item: Inspection.AutocompleteItem) => item.label === spelling,
        );

        expect(completion?.textEdit).to.have.property("newText", spelling);
        expect(completion?.powerQueryType.kind).to.equal(Type.TypeKind.Number);
    });

    it("reads a dynamic definition once per request and reflects a replacement signature", async () => {
        const definition: Library.LibraryFunction = LibraryDefinitionUtils.assertAsFunction(
            TestConstants.SimpleLibraryDefinitions.staticLibraryDefinitions.get(
                IdentifierUtils.fromDecodedName(TestConstants.TestLibraryName.DuplicateText),
            ),
        );

        const replacement: Library.LibraryFunction = { ...definition, label: "Updated signature" };
        let reads: number = 0;

        const provider: LibraryProvider = new LibraryProvider(
            createLibrary(new Map(), () => {
                reads += 1;

                return new Map([[IdentifierUtils.fromDecodedName("let"), reads === 1 ? definition : replacement]]);
            }),
            "en-US",
        );

        async function assertSignature(expected: Library.LibraryFunction): Promise<void> {
            const result: SignatureHelp | undefined = ResultUtils.assertOk(
                await provider.getSignatureHelp({
                    argumentOrdinal: 0,
                    functionName: '#"let"',
                    isNameInLocalScope: false,
                    functionType: Type.FunctionInstance,
                    triedCurrentInvokeExpression: ResultUtils.ok(undefined),
                    traceManager: NoOpTraceManagerInstance,
                    cancellationToken: undefined,
                    initialCorrelationId: undefined,
                }),
            );

            expect(result?.signatures).to.deep.equal([LibraryDefinitionUtils.signatureInformation(expected)]);
        }

        await assertSignature(definition);
        await assertSignature(replacement);
        expect(reads).to.equal(2);
    });

    it("resolves a keyword-named function's return type and signature", async () => {
        const definition: Library.LibraryFunction = LibraryDefinitionUtils.assertAsFunction(
            TestConstants.SimpleLibraryDefinitions.staticLibraryDefinitions.get(
                IdentifierUtils.fromDecodedName(TestConstants.TestLibraryName.DuplicateText),
            ),
        );

        const library: Library.ILibrary = createLibrary(
            new Map(),
            () => new Map([[IdentifierUtils.fromDecodedName("let"), definition]]),
        );

        const settings: AnalysisSettings = analysisSettings(library);

        await TestUtils.assertEqualRootType({
            text: '#"let"("value")',
            expected: Type.TextInstance,
            settings: settings.inspectionSettings,
        });

        await TestUtils.assertEqualSignatureHelpAnalysis({
            textWithPipe: '#"let"(|',
            expected: {
                activeParameter: 0,
                activeSignature: 0,
                signatures: [LibraryDefinitionUtils.signatureInformation(definition)],
            },
            analysisSettings: settings,
        });
    });

    it("suggests a valid M reference for a misspelled library name", async () => {
        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("Sales Report"), numberDefinition]]),
        );

        const diagnostics: Diagnostic[] = await TestUtils.assertValidateDiagnostics({
            text: '#"Sales Repor"',
            analysisSettings: analysisSettings(library),
            validationSettings: { ...TestConstants.SimpleLibraryValidateAllSettings, library },
        });

        expect(diagnostics).to.have.lengthOf(1);

        expect(diagnostics[0].message).to.equal(
            `Cannot find the name '#"Sales Repor"', did you mean '#"Sales Report"'?`,
        );
    });

    it("scores escaped library references by their decoded names", async () => {
        const diagnostics: Diagnostic[] = await TestUtils.assertValidateDiagnostics({
            text: '#"List#(002E)Counx"',
            analysisSettings: TestConstants.StandardLibraryAnalysisSettings,
            validationSettings: TestConstants.StandardLibraryValidateAllSettings,
        });

        expect(diagnostics.map((diagnostic: Diagnostic) => diagnostic.message)).to.deep.equal([
            `Cannot find the name '#"List#(002E)Counx"', did you mean 'List.Count'?`,
        ]);

        const items: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: '#"List#(002E)Cou|nt"',
            analysisSettings: TestConstants.StandardLibraryAnalysisSettings,
        });

        expect(
            items?.find((item: Inspection.AutocompleteItem) => item.label === "List.Count")?.jaroWinklerScore,
        ).to.equal(1);
    });

    it("renders normalized library keys as M references in completions", async () => {
        const library: Library.ILibrary = createLibrary(
            new Map([[IdentifierUtils.fromDecodedName("Sales Report"), numberDefinition]]),
            () =>
                new Map([
                    [IdentifierUtils.fromDecodedName("#date"), numberDefinition],
                    [IdentifierUtils.fromDecodedName("@Sales"), numberDefinition],
                ]),
        );

        const items: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: "Sales|",
            analysisSettings: analysisSettings(library),
        });

        const labels: string[] | undefined = items
            ?.filter((item: Inspection.AutocompleteItem) => item.documentation !== undefined)
            .map((item: Inspection.AutocompleteItem) => item.label);

        expect(labels).to.include.members(['#"Sales Report"', '#"@Sales"', "#date"]);
    });

    it("does not duplicate completions after resolving an alias", async () => {
        const definitions: Library.LibraryDefinitionMap = new Map([
            [IdentifierUtils.fromDecodedName("Query1"), numberDefinition],
        ]);

        const library: Library.ILibrary = createLibrary(new Map(), () => definitions);

        expect(lookup(library, "Query1")).to.equal(numberDefinition);

        const completions: Inspection.AutocompleteItem[] | undefined = await TestUtils.assertAutocompleteAnalysis({
            textWithPipe: "Query|",
            analysisSettings: analysisSettings(library),
        });

        const queryCompletions: Inspection.AutocompleteItem[] | undefined = completions?.filter(
            (item: Inspection.AutocompleteItem) => item.label.includes("Query1"),
        );

        expect(queryCompletions).to.have.lengthOf(1);
        expect(queryCompletions?.[0]?.label).to.equal("Query1");
    });
});

function lookup(library: Library.ILibrary, source: string): Library.TLibraryDefinition | undefined {
    return LibraryDefinitionUtils.getDefinition(
        library.libraryDefinitions,
        Assert.asDefined(LibraryKeyUtils.fromSource(source)),
    );
}

function createLibrary(
    staticLibraryDefinitions: Library.LibraryDefinitionMap,
    dynamicLibraryDefinitions: () => Library.LibraryDefinitionMap = () => new Map(),
): Library.ILibrary {
    const libraryDefinitions: Library.LibraryDefinitions = {
        staticLibraryDefinitions,
        dynamicLibraryDefinitions,
    };

    return {
        libraryDefinitions,
        externalTypeResolver: LibraryDefinitionUtils.externalTypeResolver(libraryDefinitions),
    };
}

function analysisSettings(library: Library.ILibrary): AnalysisSettings {
    return {
        ...TestConstants.SimpleLibraryAnalysisSettings,
        inspectionSettings: {
            ...TestConstants.SimpleInspectionSettings,
            library,
        },
    };
}
