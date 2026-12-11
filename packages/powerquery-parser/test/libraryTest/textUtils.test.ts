// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import { TextUtils } from "../../src/language";

describe("TextUtils", () => {
    for (const [escaped, expected] of [
        ["List#(002E)Count", "List.Count"],
        ["#(0000002E)", "."],
        ["#(0001F600)", "\u{1F600}"],
        ["#(cr,lf,tab,002E)", "\r\n\t."],
        ["#(#)(002E)", "#(002E)"],
        ["#(002E,invalid)", undefined],
        ["#(FFFFFFFF)", undefined],
    ] as const) {
        it(`decodes character escapes once: ${escaped}`, () => {
            expect(TextUtils.unescape(escaped)).to.equal(expected);
        });
    }

    it(`escape`, () => {
        const unescaped: string = 'Encode \t\t and \r\n and "quotes" but not this #(tab)';
        const escaped: string = 'Encode #(tab)#(tab) and #(cr,lf) and ""quotes"" but not this #(#)(tab)';

        expect(TextUtils.escape(unescaped)).to.equal(escaped);
        expect(TextUtils.unescape(escaped)).to.equal(unescaped);
    });

    it("decodes a valid hex escape and a literal escape marker without rescanning the result", () => {
        expect(TextUtils.unescape("A#(0042)#(#)(bad)")).to.equal("AB#(bad)");
    });

    for (const body of ["A#(bad)", "A#(0042", "A#(00110000)", "A#(0042)#(bad)", "A#(0042\n)", 'A"']) {
        it(`rejects malformed quoted content ${JSON.stringify(body)}`, () => {
            expect(TextUtils.unescape(body)).to.equal(undefined);
        });
    }
});
