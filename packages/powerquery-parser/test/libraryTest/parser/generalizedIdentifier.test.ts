// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import * as ParserTestUtils from "./parserTestUtils";
import { AssertTestUtils } from "../../testUtils";
import { Ast } from "../../../src/language";
import { DefaultSettings } from "../../../src";

describe("Parser.GeneralizedIdentifier with spaced periods", () => {
    // Inputs accepted by Power Query in Excel, see issue #462.
    const accepted: ReadonlyArray<readonly [string, string]> = [
        ["[a . b = 1]", "a . b"],
        ["value[a . b]", "a . b"],
        ["type [a . b = text]", "a . b"],
        ["[a .b = 1]", "a .b"],
        ["[a.b . c d . if = 1]", "a.b . c d . if"],
        ["[a . 5 = 1]", "a . 5"],
        ["[[a . b], [c]]", "a . b"],
        ["[a . . b = 1]", "a . . b"],
        ["[a. . . b = 1]", "a. . . b"],
        ["[a . .b . . c = 1]", "a . .b . . c"],
        ["value[a . . b]", "a . . b"],
        ["type [a . . b = text]", "a . . b"],
        ["[a.b = 1]", "a.b"],
    ];

    for (const [text, literal] of accepted) {
        it(`parses ${text}`, async () => {
            await AssertTestUtils.assertGetLexParseOk(DefaultSettings, text);

            const node: Ast.GeneralizedIdentifier =
                await ParserTestUtils.assertGetNthNodeOfKind<Ast.GeneralizedIdentifier>(
                    text,
                    Ast.NodeKind.GeneralizedIdentifier,
                    1,
                );

            expect(node.literal).to.equal(literal);
        });
    }

    for (const text of ["[a..b = 1]", "[a .. b = 1]", ".x"]) {
        it(`rejects ${text}`, async () => {
            await AssertTestUtils.assertGetLexParseError(DefaultSettings, text);
        });
    }
});
