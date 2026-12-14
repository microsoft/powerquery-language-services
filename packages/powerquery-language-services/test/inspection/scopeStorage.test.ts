// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import * as PQP from "@microsoft/powerquery-parser";
import {
    Constant,
    IdentifierUtils,
    NormalizedIdentifier,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMap,
    NodeIdMapIterator,
    TXorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { expect } from "chai";
import { rejects } from "node:assert/strict";

import * as ScopeBindingsUtils from "../../src/inspection/scope/scopeBindingsUtils";
import { Inspection, InspectionSettings } from "../../src";
import { ScopeBindings, ScopeMapKind } from "../../src/inspection/scope/scopeBindings";

// Object values let these tests verify that shared maps preserve descriptor identity.
interface Value {
    readonly id: number;
}

describe("Shared scope storage", () => {
    for (const [text, literal, kind] of [
        ["(List.Count) => @List.Count", "@List.Count", Inspection.ScopeItemKind.Parameter],
        ['(List.Count) => @#"List.Count"', '@#"List.Count"', Inspection.ScopeItemKind.Parameter],
        ["let List.Count = 1 in (List.Count) => @List.Count", "@List.Count", Inspection.ScopeItemKind.Parameter],
        ['each #"_"', '#"_"', Inspection.ScopeItemKind.Each],
        ["each @_", "@_", Inspection.ScopeItemKind.Each],
        ['each @#"_"', '@#"_"', Inspection.ScopeItemKind.Each],
        ['let #"List#(002E)Count" = 1 in List.Count', "List.Count", Inspection.ScopeItemKind.LetVariable],
        ['let List.Count = 1 in #"List#(002E)Count"', '#"List#(002E)Count"', Inspection.ScopeItemKind.LetVariable],
    ] as const) {
        it(`resolves equivalent identifier spellings in the shared scope: ${text}`, async () => {
            const parsed: PQP.Task.ParseTaskOk = await parse(text);
            const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.rightMostLeaf).id;

            const scope: Inspection.NodeScope = PQP.ResultUtils.assertOk(
                await Inspection.tryNodeScope(
                    PQP.DefaultSettings,
                    parsed.nodeIdMapCollection,
                    undefined,
                    target,
                    Inspection.ScopeUtils.createScopeById(),
                ),
            );

            const item: Inspection.TScopeItem = PQP.Assert.asDefined(
                Inspection.ScopeUtils.findScopeItemByLiteral(scope, literal),
            );

            expect(item.kind).to.equal(kind);
            expect(item.isRecursive).to.equal(false);
        });
    }

    it("rejects scope ancestry beyond the configured depth before publishing a scope", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("(1)");
        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.leafIds.values().next().value);
        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();

        const settings: PQP.CommonSettings & Pick<InspectionSettings, "maxDepthThreshold"> = {
            ...PQP.DefaultSettings,
            maxDepthThreshold: { scopeResolution: 1 },
        };

        await rejects(
            Inspection.assertGetOrCreateNodeScope(settings, parsed.nodeIdMapCollection, undefined, target, scopes),
            (error: unknown) =>
                error instanceof PQP.CommonError.CommonError &&
                error.innerError instanceof PQP.CommonError.MaxDepthReachedError,
        );

        const tried: Inspection.TriedNodeScope = await Inspection.tryNodeScope(
            settings,
            parsed.nodeIdMapCollection,
            undefined,
            target,
            scopes,
        );

        expect(PQP.ResultUtils.assertError(tried).innerError).to.be.instanceOf(PQP.CommonError.MaxDepthReachedError);
        expect(scopes.scopes.size).to.equal(0);

        const root: Inspection.TriedNodeScope = await Inspection.tryNodeScope(
            settings,
            parsed.nodeIdMapCollection,
            undefined,
            parsed.ast.id,
            scopes,
        );

        expect(PQP.ResultUtils.isOk(root)).to.equal(true);
    });

    it("reuses a cached scope even when the current depth limit would prevent rebuilding it", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("(1)");
        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.leafIds.values().next().value);
        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();

        const scope: Inspection.NodeScope = await Inspection.assertGetOrCreateNodeScope(
            PQP.DefaultSettings,
            parsed.nodeIdMapCollection,
            undefined,
            target,
            scopes,
        );

        const tried: Inspection.TriedNodeScope = await Inspection.tryNodeScope(
            { ...PQP.DefaultSettings, maxDepthThreshold: { scopeResolution: 1 } },
            parsed.nodeIdMapCollection,
            undefined,
            target,
            scopes,
        );

        expect(PQP.ResultUtils.assertOk(tried)).to.equal(scope);
    });

    it("does not enumerate inherited bindings when constructing or looking up an overlay", () => {
        const parent: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("parent"), { id: 1 }],
        ]);

        const own: Map<NormalizedIdentifier, Value> = new Map([[IdentifierUtils.fromDecodedName("own"), { id: 2 }]]);

        parent.entries = (): MapIterator<[NormalizedIdentifier, Value]> => {
            throw new Error("Unexpected parent enumeration");
        };

        parent[Symbol.iterator] = parent.entries;
        own.entries = parent.entries;
        own[Symbol.iterator] = own.entries;
        const scope: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(parent, own);
        expect(ScopeBindingsUtils.scopeMapGet(scope, "parent")).to.deep.equal({ id: 1 });
        expect(ScopeBindingsUtils.scopeMapGet(scope, "own")).to.deep.equal({ id: 2 });
        expect(ScopeBindingsUtils.scopeMapHas(scope, "missing")).to.equal(false);

        const child: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(
            scope,
            new Map([[IdentifierUtils.fromDecodedName("child"), { id: 3 }]]),
        );

        expect(ScopeBindingsUtils.scopeMapGet(child, "parent")).to.deep.equal({ id: 1 });
        expect(ScopeBindingsUtils.scopeMapGet(child, "own")).to.deep.equal({ id: 2 });
        expect(ScopeBindingsUtils.scopeMapGet(child, "child")).to.deep.equal({ id: 3 });
    });

    it("preserves lookup and insertion order when shadowing", () => {
        const first: Value = { id: 1 };
        const second: Value = { id: 2 };
        const third: Value = { id: 3 };

        const parent: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("a"), first],
            [IdentifierUtils.fromDecodedName("b"), second],
        ]);

        const own: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("b"), third],
            [IdentifierUtils.fromDecodedName("c"), first],
        ]);

        const actual: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(parent, own);
        const expected: Map<NormalizedIdentifier, Value> = new Map([...parent, ...own]);

        expect([...ScopeBindingsUtils.scopeMapEntries(actual)]).to.deep.equal([...expected]);
        expect([...ScopeBindingsUtils.scopeMapKeys(actual)]).to.deep.equal([...expected.keys()]);
        expect(ScopeBindingsUtils.scopeMapGet(actual, "b")).to.equal(third);
        expect(ScopeBindingsUtils.scopeMapHas(actual, "missing")).to.equal(false);
        expect(ScopeBindingsUtils.scopeMapGet(actual, "missing")).to.equal(undefined);
        expect(parent.get(IdentifierUtils.fromDecodedName("b"))).to.equal(second);
    });

    it("exposes an outer binding when the current non-recursive binding is masked", () => {
        const outer: Value = { id: 1 };
        const inner: Value = { id: 2 };
        const recursive: Value = { id: 3 };

        const base: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("a"), inner],
            [IdentifierUtils.fromDecodedName("b"), inner],
        ]);

        const own: Inspection.ScopeMap<Value> = {
            kind: ScopeMapKind.Binding,
            base,
            ordinary: base,
            self: { key: IdentifierUtils.fromDecodedName("a"), recursive },
        };

        const actual: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(
            new Map([[IdentifierUtils.fromDecodedName("a"), outer]]),
            own,
        );

        expect([...ScopeBindingsUtils.scopeMapKeys(own)]).to.deep.equal(["b"]);
        expect(ScopeBindingsUtils.scopeMapGet(own, "a")).to.equal(undefined);
        expect(ScopeBindingsUtils.scopeMapHas(own, "a")).to.equal(false);
        expect(ScopeBindingsUtils.scopeMapGet(actual, "a")).to.equal(outer);
        expect(ScopeBindingsUtils.scopeMapGet(actual, "@a")).to.equal(recursive);
        expect(ScopeBindingsUtils.scopeMapHas(own, "@a")).to.equal(true);
        expect(ScopeBindingsUtils.scopeMapHas(actual, "a")).to.equal(true);
        expect([...ScopeBindingsUtils.scopeMapKeys(actual)]).to.deep.equal(["a", "b"]);
        expect(base.get(IdentifierUtils.fromDecodedName("a"))).to.equal(inner);
    });

    it("shares empty overlays and traverses deep parent chains without recursion", () => {
        const baseValue: Value = { id: -1 };
        const base: Map<NormalizedIdentifier, Value> = new Map([[IdentifierUtils.fromDecodedName("base"), baseValue]]);
        expect(ScopeBindingsUtils.mergeScopeMaps(base, new Map())).to.equal(base);
        expect(ScopeBindingsUtils.mergeScopeMaps(new Map(), base)).to.equal(base);
        let scope: Inspection.ScopeMap<Value> = base;

        for (let index: number = 0; index < 10000; index += 1) {
            scope = ScopeBindingsUtils.mergeScopeMaps(
                scope,
                new Map([[IdentifierUtils.fromDecodedName("shared"), { id: index }]]),
            );
        }

        expect(ScopeBindingsUtils.scopeMapGet(scope, "base")).to.equal(baseValue);

        expect(ScopeBindingsUtils.scopeMapGetKey(scope, IdentifierUtils.fromDecodedName("shared"))).to.deep.equal({
            id: 9999,
        });

        expect(ScopeBindingsUtils.scopeMapHas(scope, "missing")).to.equal(false);

        expect([...ScopeBindingsUtils.scopeMapEntries(scope)]).to.deep.equal([
            ["base", baseValue],
            ["shared", { id: 9999 }],
        ]);
    });

    it("reuses the nonempty side when merging masked binding scopes", () => {
        const parent: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("parent"), { id: 1 }],
        ]);

        const empty: Inspection.ScopeMap<Value> = new Map();

        const recursive: Value = { id: 3 };

        const base: Map<NormalizedIdentifier, Value> = new Map([[IdentifierUtils.fromDecodedName("a"), { id: 2 }]]);

        const nonempty: Inspection.ScopeMap<Value> = {
            kind: ScopeMapKind.Binding,
            base,
            ordinary: base,
            self: { key: IdentifierUtils.fromDecodedName("a"), recursive },
        };

        expect([...ScopeBindingsUtils.scopeMapEntries(empty)]).to.deep.equal([]);
        expect(ScopeBindingsUtils.mergeScopeMaps(parent, empty)).to.equal(parent);
        expect(ScopeBindingsUtils.mergeScopeMaps(empty, parent)).to.equal(parent);
        expect(ScopeBindingsUtils.mergeScopeMaps(empty, nonempty)).to.equal(nonempty);
        expect(ScopeBindingsUtils.mergeScopeMaps(nonempty, empty)).to.equal(nonempty);
        expect(ScopeBindingsUtils.scopeMapGet(nonempty, "@a")).to.equal(recursive);
        expect(ScopeBindingsUtils.scopeMapHas(nonempty, "@a")).to.equal(true);
        expect(ScopeBindingsUtils.scopeMapHas(nonempty, "a")).to.equal(false);
    });

    it("keeps sibling overlay bindings independent while sharing their parent", () => {
        const parent: Map<NormalizedIdentifier, Value> = new Map([
            [IdentifierUtils.fromDecodedName("parent"), { id: 0 }],
        ]);

        const left: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(
            parent,
            new Map([[IdentifierUtils.fromDecodedName("left"), { id: 1 }]]),
        );

        const right: Inspection.ScopeMap<Value> = ScopeBindingsUtils.mergeScopeMaps(
            parent,
            new Map([
                [IdentifierUtils.fromDecodedName("right"), { id: 2 }],
                [IdentifierUtils.fromDecodedName("extra"), { id: 3 }],
            ]),
        );

        expect(ScopeBindingsUtils.scopeMapGet(left, "parent")).to.equal(
            parent.get(IdentifierUtils.fromDecodedName("parent")),
        );

        expect(ScopeBindingsUtils.scopeMapGet(right, "parent")).to.equal(
            parent.get(IdentifierUtils.fromDecodedName("parent")),
        );

        expect(ScopeBindingsUtils.scopeMapGet(left, "right")).to.equal(undefined);
        expect(ScopeBindingsUtils.scopeMapGet(right, "left")).to.equal(undefined);
        expect([...ScopeBindingsUtils.scopeMapKeys(left)]).to.deep.equal(["parent", "left"]);
        expect([...ScopeBindingsUtils.scopeMapKeys(right)]).to.deep.equal(["parent", "right", "extra"]);
    });

    it("enumerates each decoded parameter once while later duplicates replace earlier ones", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse('(a as number, b, #"a" as text) => a');
        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.rightMostLeaf).id;

        const scope: Inspection.NodeScope = PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                target,
                Inspection.ScopeUtils.createScopeById(),
            ),
        );

        const parameter: Inspection.ParameterScopeItem =
            Inspection.ScopeUtils.assertGetScopeItemChecked<Inspection.ParameterScopeItem>(
                scope,
                "a",
                Inspection.ScopeItemKind.Parameter,
            );

        expect([...ScopeBindingsUtils.scopeMapKeys(scope.scopeItemByKey)]).to.deep.equal(["a", "b"]);
        expect(parameter.type).to.equal(Constant.PrimitiveTypeConstant.Text);
        expect(ScopeBindingsUtils.scopeMapGet(scope.scopeItemByKey, '#"a"')).to.equal(parameter);
    });
});

async function parse(text: string): Promise<PQP.Task.ParseTaskOk> {
    const result: PQP.Task.TriedLexParseTask = await PQP.TaskUtils.tryLexParse(PQP.DefaultSettings, text);
    PQP.TaskUtils.assertIsParseStageOk(result);

    return result;
}

function scopeItem(
    pair: NodeIdMapIterator.LetKeyValuePair,
    isRecursive: boolean = false,
): Inspection.LetVariableScopeItem {
    return {
        kind: Inspection.ScopeItemKind.LetVariable,
        nodeId: pair.source.node.id,
        isRecursive,
        key: pair.key,
        value: pair.value,
    };
}

describe("Shared sibling bindings", () => {
    for (const text of [
        "let a = 1, b = a, c = b in c",
        'let a = 1, #"a" = 2, b = a in b',
        'let a = 1, b = 2, #"a" = 3, c = a in c',
        'let #"a@b" = 1, c = #"a@b" in c',
        'let #"a b" = 1, #"if" = 2 in #"if"',
    ]) {
        it(`matches materialized scopes for ${text}`, async () => {
            const parsed: PQP.Task.ParseTaskOk = await parse(text);

            const pairs: ReadonlyArray<NodeIdMapIterator.LetKeyValuePair> = NodeIdMapIterator.iterLetExpression(
                parsed.nodeIdMapCollection,
                XorNodeUtils.boxAst(parsed.ast),
            );

            const bindings: ScopeBindings<Inspection.LetVariableScopeItem> = ScopeBindingsUtils.createScopeBindings(
                pairs,
                scopeItem,
                undefined,
            );

            const all: Inspection.ScopeMap<Inspection.LetVariableScopeItem> = bindings.all;

            const allEntries: [NormalizedIdentifier, Inspection.LetVariableScopeItem][] = [
                ...ScopeBindingsUtils.scopeMapEntries(all),
            ];

            for (const ownId of [undefined, ...pairs.map((pair: NodeIdMapIterator.LetKeyValuePair) => pair.key.id)]) {
                const expected: Map<NormalizedIdentifier, Inspection.LetVariableScopeItem> = new Map();
                const expectedInclusive: Map<NormalizedIdentifier, Inspection.LetVariableScopeItem> = new Map();

                for (const pair of pairs) {
                    const recursive: boolean = pair.key.id === ownId;

                    const key: NormalizedIdentifier = PQP.Assert.asDefined(
                        IdentifierUtils.getNormalizedIdentifier(pair.parsedKey),
                    );

                    expectedInclusive.set(key, scopeItem(pair, recursive));

                    if (!recursive) {
                        expected.set(key, scopeItem(pair));
                    }
                }

                const actual: Inspection.ScopeMap<Inspection.LetVariableScopeItem> =
                    ownId === undefined ? bindings.all : ScopeBindingsUtils.scopeForSelf(bindings, ownId);

                expect([...ScopeBindingsUtils.scopeMapEntries(actual)]).to.deep.equal([...expected]);
                expect([...ScopeBindingsUtils.scopeMapEntries(actual, true)]).to.deep.equal([...expectedInclusive]);
            }

            expect(bindings.all).to.equal(all);
            expect([...ScopeBindingsUtils.scopeMapEntries(bindings.all)]).to.deep.equal(allEntries);
        });
    }

    it("interns ordinary and recursive descriptors instead of recreating them for every sibling", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("let a = 1, b = 2, c = 3 in c");

        const pairs: ReadonlyArray<NodeIdMapIterator.LetKeyValuePair> = NodeIdMapIterator.iterLetExpression(
            parsed.nodeIdMapCollection,
            XorNodeUtils.boxAst(parsed.ast),
        );

        let calls: number = 0;

        const bindings: ScopeBindings<Inspection.LetVariableScopeItem> = ScopeBindingsUtils.createScopeBindings(
            pairs,
            (pair: NodeIdMapIterator.LetKeyValuePair) => {
                calls += 1;

                return scopeItem(pair);
            },
            undefined,
        );

        expect(bindings.bindingByKeyId.get(pairs[0].key.id)?.recursive).to.equal(undefined);

        const ordinary: Inspection.LetVariableScopeItem = PQP.Assert.asDefined(
            ScopeBindingsUtils.scopeMapGetKey(bindings.all, IdentifierUtils.fromDecodedName("a")),
        );

        const a: Inspection.ScopeMap<Inspection.LetVariableScopeItem> = ScopeBindingsUtils.scopeForSelf(
            bindings,
            pairs[0].key.id,
        );

        const b: Inspection.ScopeMap<Inspection.LetVariableScopeItem> = ScopeBindingsUtils.scopeForSelf(
            bindings,
            pairs[1].key.id,
        );

        expect(ScopeBindingsUtils.scopeMapGet(a, "c")).to.equal(ScopeBindingsUtils.scopeMapGet(b, "c"));

        expect(ScopeBindingsUtils.scopeMapGet(a, "@a")).to.equal(
            ScopeBindingsUtils.scopeMapGet(ScopeBindingsUtils.scopeForSelf(bindings, pairs[0].key.id), "@a"),
        );

        expect(ScopeBindingsUtils.scopeMapGet(a, "@a")).to.deep.equal({ ...ordinary, isRecursive: true });
        expect(ScopeBindingsUtils.scopeMapGet(a, "@a")).not.to.equal(ordinary);
        expect(ScopeBindingsUtils.scopeMapGet(b, "a")).to.equal(ordinary);
        expect(ordinary.isRecursive).to.equal(false);

        expect(bindings.bindingByKeyId.get(pairs[0].key.id)?.recursive).to.equal(
            ScopeBindingsUtils.scopeMapGet(a, "@a"),
        );

        expect(bindings.bindingByKeyId.get(pairs[2].key.id)?.recursive).to.equal(undefined);
        expect(calls).to.equal(3);
    });
});

describe("Completed scope inspection cache", () => {
    it("keeps completion metadata with its document-owned cache", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("let a = 1 in a");
        const first: Inspection.TypeCache = Inspection.TypeCacheUtils.emptyCache();
        const second: Inspection.TypeCache = Inspection.TypeCacheUtils.emptyCache();
        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.rightMostLeaf).id;

        PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                target,
                first.scopeById,
            ),
        );

        expect(first.scopeById.inspectedNodes.has(parsed.ast)).to.equal(true);
        expect(second.scopeById.inspectedNodes.has(parsed.ast)).to.equal(false);
        expect(second.scopeById.scopes.size).to.equal(0);

        PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                target,
                second.scopeById,
            ),
        );

        Inspection.ScopeUtils.clearScopeById(first.scopeById);
        expect(first.scopeById.scopes.size).to.equal(0);
        expect(first.scopeById.inspectedNodes.has(parsed.ast)).to.equal(false);
        expect(second.scopeById.inspectedNodes.has(parsed.ast)).to.equal(true);
    });

    it("reuses completed ancestor inspection across requests for different nodes", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("let a = 1, b = (x) => x in b");

        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();
        let rootInspections: number = 0;

        const markInspectionComplete: (node: TXorNode["node"]) => WeakSet<TXorNode["node"]> =
            scopes.inspectedNodes.add.bind(scopes.inspectedNodes);

        scopes.inspectedNodes.add = (node: TXorNode["node"]): WeakSet<TXorNode["node"]> => {
            if (node === parsed.ast) {
                rootInspections += 1;
            }

            return markInspectionComplete(node);
        };

        const pairs: ReadonlyArray<NodeIdMapIterator.LetKeyValuePair> = NodeIdMapIterator.iterLetExpression(
            parsed.nodeIdMapCollection,
            XorNodeUtils.boxAst(parsed.ast),
        );

        PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                PQP.Assert.asDefined(pairs[0].value).node.id,
                scopes,
            ),
        );

        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.rightMostLeaf).id;
        expect(scopes.scopes.has(target)).to.equal(false);
        expect(rootInspections).to.equal(1);

        PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(PQP.DefaultSettings, parsed.nodeIdMapCollection, undefined, target, scopes),
        );

        expect(scopes.scopes.has(target)).to.equal(true);
        expect(rootInspections).to.equal(1);
    });

    it("preserves completion on publication but invalidates replacement, deletion and clearing", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("1");
        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();

        const scope: Inspection.NodeScope = {
            createdForNodeId: parsed.ast.id,
            scopeItemByKey: new Map(),
        };

        Inspection.ScopeUtils.setScopeById(scopes, parsed.ast.id, scope);
        scopes.inspectedNodes.add(parsed.ast);
        Inspection.ScopeUtils.setScopeById(scopes, -1, scope);
        Inspection.ScopeUtils.setScopeById(scopes, parsed.ast.id, scope);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(true);
        expect(Inspection.ScopeUtils.deleteScopeById(scopes, -2)).to.equal(false);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(true);

        Inspection.ScopeUtils.setScopeById(scopes, parsed.ast.id, { ...scope });
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(false);
        scopes.inspectedNodes.add(parsed.ast);
        expect(Inspection.ScopeUtils.deleteScopeById(scopes, -1)).to.equal(true);
        Inspection.ScopeUtils.setScopeById(scopes, -1, scope);
        expect(scopes.scopes.size).to.equal(2);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(false);

        scopes.inspectedNodes.add(parsed.ast);
        Inspection.ScopeUtils.clearScopeById(scopes);
        expect(scopes.scopes.size).to.equal(0);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(false);
    });

    it("does not mark partially cancelled inspection complete", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("section S; shared a = 1; shared b = a; shared c = b;");

        const pairs: ReadonlyArray<NodeIdMapIterator.SectionKeyValuePair> = NodeIdMapIterator.iterSection(
            parsed.nodeIdMapCollection,
            XorNodeUtils.boxAst(parsed.ast),
        );

        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();
        const target: number = PQP.Assert.asDefined(pairs[2].value).node.id;

        const cancellationToken: PQP.ICancellationToken = {
            ...PQP.NoOpCancellationToken,
            throwIfCancelled: () => {
                if (scopes.scopes.size !== 0) {
                    throw new PQP.CommonError.CancellationError(cancellationToken, "First scope was published");
                }
            },
        };

        const cancelled: Inspection.TriedNodeScope = await Inspection.tryNodeScope(
            { ...PQP.DefaultSettings, cancellationToken },
            parsed.nodeIdMapCollection,
            undefined,
            target,
            scopes,
        );

        expect(PQP.ResultUtils.isError(cancelled)).to.equal(true);
        expect(scopes.scopes.size).to.equal(1);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(false);

        const retried: Inspection.NodeScope = PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(PQP.DefaultSettings, parsed.nodeIdMapCollection, undefined, target, scopes),
        );

        const fresh: Inspection.NodeScope = PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                target,
                Inspection.ScopeUtils.createScopeById(),
            ),
        );

        expect([...ScopeBindingsUtils.scopeMapEntries(retried.scopeItemByKey)]).to.deep.equal([
            ...ScopeBindingsUtils.scopeMapEntries(fresh.scopeItemByKey),
        ]);

        expect(ScopeBindingsUtils.scopeMapHas(retried.scopeItemByKey, "b")).to.equal(true);
        expect(scopes.inspectedNodes.has(parsed.ast)).to.equal(true);
    });

    it("checks cancellation before reusing completed ancestor inspection", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("let a = 1, b = (x) => x in b");
        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();

        const pairs: ReadonlyArray<NodeIdMapIterator.LetKeyValuePair> = NodeIdMapIterator.iterLetExpression(
            parsed.nodeIdMapCollection,
            XorNodeUtils.boxAst(parsed.ast),
        );

        PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                parsed.nodeIdMapCollection,
                undefined,
                PQP.Assert.asDefined(pairs[0].value).node.id,
                scopes,
            ),
        );

        const target: number = PQP.Assert.asDefined(parsed.nodeIdMapCollection.rightMostLeaf).id;
        expect(scopes.scopes.has(target)).to.equal(false);

        const cancelled: Inspection.TriedNodeScope = await Inspection.tryNodeScope(
            { ...PQP.DefaultSettings, cancellationToken: PQP.ExpiredCancellationToken },
            parsed.nodeIdMapCollection,
            undefined,
            target,
            scopes,
        );

        expect(PQP.ResultUtils.isError(cancelled)).to.equal(true);
    });

    it("rebuilds scopes after cache clearing, removal and reuse with another document", async () => {
        const parsed: PQP.Task.ParseTaskOk = await parse("section S; shared a = 1; shared b = a;");
        const maps: NodeIdMap.Collection = parsed.nodeIdMapCollection;
        const scopes: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();
        const leafId: number = PQP.Assert.asDefined(maps.rightMostLeaf).id;

        const inspect: () => Promise<Inspection.NodeScope> = async () =>
            PQP.ResultUtils.assertOk(
                await Inspection.tryNodeScope(PQP.DefaultSettings, maps, undefined, leafId, scopes),
            );

        const initial: Inspection.NodeScope = await inspect();
        const originalSize: number = scopes.scopes.size;
        Inspection.ScopeUtils.deleteScopeById(scopes, leafId);
        Inspection.ScopeUtils.setScopeById(scopes, -1, initial);
        expect(scopes.scopes.size).to.equal(originalSize);

        expect([...ScopeBindingsUtils.scopeMapEntries((await inspect()).scopeItemByKey)]).to.deep.equal([
            ...ScopeBindingsUtils.scopeMapEntries(initial.scopeItemByKey),
        ]);

        Inspection.ScopeUtils.clearScopeById(scopes);

        expect([...ScopeBindingsUtils.scopeMapEntries((await inspect()).scopeItemByKey)]).to.deep.equal([
            ...ScopeBindingsUtils.scopeMapEntries(initial.scopeItemByKey),
        ]);

        const other: PQP.Task.ParseTaskOk = await parse("let different = 1 in different");
        Inspection.ScopeUtils.clearScopeById(scopes);

        const otherScope: Inspection.NodeScope = PQP.ResultUtils.assertOk(
            await Inspection.tryNodeScope(
                PQP.DefaultSettings,
                other.nodeIdMapCollection,
                undefined,
                PQP.Assert.asDefined(other.nodeIdMapCollection.rightMostLeaf).id,
                scopes,
            ),
        );

        expect(ScopeBindingsUtils.scopeMapHas(otherScope.scopeItemByKey, "different")).to.equal(true);
        expect(ScopeBindingsUtils.scopeMapHas(otherScope.scopeItemByKey, "a")).to.equal(false);
    });
});
