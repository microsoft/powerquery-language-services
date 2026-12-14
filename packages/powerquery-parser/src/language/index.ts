// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

export * as IdentifierUtils from "./identifierUtils";
export * as ParsedIdentifier from "./parsedIdentifier";
export type { NormalizedIdentifier } from "./parsedIdentifier";
export * as TextUtils from "./textUtils";
import * as Comment from "./comment";
import * as Token from "./token";

export { Comment, Token };
export * from "./ast";
export * from "./constant";
export * from "./keyword";
export * from "./type";
