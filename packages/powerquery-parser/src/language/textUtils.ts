// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

export function escape(text: string): string {
    let result: string = text;

    for (const [regexp, escaped] of UnescapedWhitespaceRegexp) {
        result = result.replace(regexp, escaped);
    }

    return result;
}

export function unescape(text: string): string {
    return text.replace(QuotedTextToken, (token: string) => unescapeToken(token) ?? token);
}

// Check quoted content before normalization so malformed escapes cannot become identifier names.
export function isValidQuotedTextBody(body: string): boolean {
    for (const [token] of body.matchAll(QuotedTextToken)) {
        if (unescapeToken(token) === undefined) {
            return false;
        }
    }

    return true;
}

// While scanning quoted content, interpret one token and reject malformed quote or escape syntax.
function unescapeToken(token: string): string | undefined {
    if (token === '""') {
        return '"';
    } else if (token === '"' || !token.endsWith(/* searchString */ ")")) {
        return undefined;
    }

    let result: string = "";

    for (const escapeSequence of token.slice(/* start */ 2, /* end */ -1).split(/* separator */ ",")) {
        const decoded: string | undefined = decodeEscape(escapeSequence);

        if (decoded === undefined) {
            return undefined;
        }

        result += decoded;
    }

    return result;
}

// After splitting an escape token, interpret one named or numeric escape component.
function decodeEscape(escapeSequence: string): string | undefined {
    switch (escapeSequence) {
        case "cr":
            return "\r";

        case "lf":
            return "\n";

        case "tab":
            return "\t";

        case "#":
            return "#";

        default: {
            const codePoint: number = /^(?:[\da-f]{4}|[\da-f]{8})$/i.test(escapeSequence)
                ? Number.parseInt(escapeSequence, /* radix */ 16)
                : Infinity;

            return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
        }
    }
}

// Stop a malformed escape before another escape or quote so later tokens can still be decoded.
const QuotedTextToken: RegExp = /""?|#\((?:[^#()"]|#(?!\())*\)?/g;

const UnescapedWhitespaceRegexp: ReadonlyArray<[RegExp, string]> = [
    [/#/gm, "#(#)"],
    [/\r\n/gm, `#(cr,lf)`],
    [/\r/gm, `#(cr)`],
    [/\n/gm, `#(lf)`],
    [/\t/gm, `#(tab)`],
    [/"/gm, `""`],
];
