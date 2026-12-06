import path from 'node:path';
import { parse } from '@babel/parser';
import type * as t from '@babel/types';
import { Type } from '@google/genai';
import { transform } from 'esbuild';
import { getGeminiModel } from './config.ts';
import { generateStructuredJson, resolveLlmTarget, type ResolvedLlmTarget } from './llmProvider.ts';
import type { SemanticConflict, SemanticMergeReport } from './types.ts';
import { buildUnifiedDiff } from './workspace.ts';

export const GEMINI_RECONCILER_MODEL = getGeminiModel();

export interface ReconcilePromptPayload {
  conflicts: SemanticConflict[];
  symbolSignatures: Record<string, string[]>;
  minimalDiffs: Array<{
    file: string;
    branchADiff?: string;
    branchBDiff?: string;
    currentContent?: string;
  }>;
}

export interface ReconcileOptions {
  branchAId?: string;
  branchBId?: string;
  allBranchDeltas?: BranchDeltaInput[];
  /** Optional per-request BYOK Gemini API key (never persisted to disk/logs). */
  apiKey?: string;
  /** Optional per-request BYOK NVIDIA NIM API key (never persisted to disk/logs). */
  nvidiaApiKey?: string;
  /** Optional custom reconciler override for deterministic unit testing. */
  reconcilerFn?: (payload: ReconcilePromptPayload) => Promise<{
    resolvable: boolean;
    rationale?: string;
    patchedFiles: Record<string, string>;
  }>;
}

export interface BranchDeltaInput {
  branchId: string;
  written: Record<string, string>;
  deleted: string[];
}

interface DiffHunk {
  baseStart: number;
  baseEnd: number;
  replacementLines: string[];
  branchId: string;
}

interface ParamInfo {
  name: string;
  typeText: string;
  optional: boolean;
  hasDefault: boolean;
  rest: boolean;
}

interface ExportedSymbolInfo {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'reexport';
  params?: ParamInfo[];
  minArity?: number;
  maxArity?: number;
  returnTypeText?: string;
  typeText?: string;
  signatureText: string;
}

interface ImportBinding {
  source: string;
  resolvedFile: string | null;
  importedName: string;
  localName: string;
  isTypeOnly: boolean;
  isNamespace: boolean;
  line: number;
}

type InferredArgType =
  | 'number'
  | 'string'
  | 'boolean'
  | 'object'
  | 'array'
  | 'null'
  | 'undefined'
  | 'unknown';

interface CallSiteInfo {
  calleeName: string;
  namespaceName?: string;
  argCount: number;
  hasSpread: boolean;
  argTypes: InferredArgType[];
  line: number;
}

interface FileAstProfile {
  filePath: string;
  parseError?: string;
  exports: Map<string, ExportedSymbolInfo>;
  imports: ImportBinding[];
  calls: CallSiteInfo[];
}

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']);

function isCodeFile(filePath: string): boolean {
  return CODE_EXTENSIONS.has(path.posix.extname(filePath).toLowerCase());
}

// ============================================================================
// 1. LCS-BASED 3-WAY LINE DIFF & NON-OVERLAPPING MERGE
// ============================================================================

function computeLcsMatches(baseLines: string[], targetLines: string[]): Array<[number, number]> {
  const m = baseLines.length;
  const n = targetLines.length;

  // Guard huge files with simple prefix/suffix trimming first
  let start = 0;
  while (start < m && start < n && baseLines[start] === targetLines[start]) {
    start += 1;
  }
  let endBase = m - 1;
  let endTarget = n - 1;
  while (
    endBase >= start &&
    endTarget >= start &&
    baseLines[endBase] === targetLines[endTarget]
  ) {
    endBase -= 1;
    endTarget -= 1;
  }

  const prefixMatches: Array<[number, number]> = [];
  for (let i = 0; i < start; i += 1) {
    prefixMatches.push([i, i]);
  }

  const midBase = baseLines.slice(start, endBase + 1);
  const midTarget = targetLines.slice(start, endTarget + 1);
  const mm = midBase.length;
  const nn = midTarget.length;

  const midMatches: Array<[number, number]> = [];
  if (mm > 0 && nn > 0 && mm * nn <= 2_000_000) {
    const dp: Int32Array[] = Array.from({ length: mm + 1 }, () => new Int32Array(nn + 1));
    for (let i = mm - 1; i >= 0; i -= 1) {
      for (let j = nn - 1; j >= 0; j -= 1) {
        if (midBase[i] === midTarget[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < mm && j < nn) {
      if (midBase[i] === midTarget[j]) {
        midMatches.push([start + i, start + j]);
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }

  const suffixMatches: Array<[number, number]> = [];
  const suffixLen = m - 1 - endBase;
  for (let k = 0; k < suffixLen; k += 1) {
    suffixMatches.push([endBase + 1 + k, endTarget + 1 + k]);
  }

  return [...prefixMatches, ...midMatches, ...suffixMatches];
}

function computeLineHunks(baseText: string, branchText: string, branchId: string): DiffHunk[] {
  const baseLines = baseText.split('\n');
  const branchLines = branchText.split('\n');
  const matches = computeLcsMatches(baseLines, branchLines);
  const hunks: DiffHunk[] = [];

  let prevBase = 0;
  let prevBranch = 0;

  for (const [bIdx, tIdx] of matches) {
    if (bIdx > prevBase || tIdx > prevBranch) {
      hunks.push({
        baseStart: prevBase,
        baseEnd: bIdx,
        replacementLines: branchLines.slice(prevBranch, tIdx),
        branchId,
      });
    }
    prevBase = bIdx + 1;
    prevBranch = tIdx + 1;
  }

  if (prevBase < baseLines.length || prevBranch < branchLines.length) {
    hunks.push({
      baseStart: prevBase,
      baseEnd: baseLines.length,
      replacementLines: branchLines.slice(prevBranch),
      branchId,
    });
  }

  return hunks;
}

function hunksOverlap(a: DiffHunk, b: DiffHunk): boolean {
  const aIsInsert = a.baseStart === a.baseEnd;
  const bIsInsert = b.baseStart === b.baseEnd;

  if (aIsInsert && bIsInsert) {
    return a.baseStart === b.baseStart;
  }
  if (aIsInsert) {
    return a.baseStart > b.baseStart && a.baseStart < b.baseEnd;
  }
  if (bIsInsert) {
    return b.baseStart > a.baseStart && b.baseStart < a.baseEnd;
  }
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

function sameHunkEffect(a: DiffHunk, b: DiffHunk): boolean {
  return (
    a.baseStart === b.baseStart &&
    a.baseEnd === b.baseEnd &&
    a.replacementLines.length === b.replacementLines.length &&
    a.replacementLines.every((line, idx) => line === b.replacementLines[idx])
  );
}

function mergeFileThreeWay(
  filePath: string,
  baseContent: string | undefined,
  edits: Array<{ branchId: string; content: string | null }>,
): { mergedContent: string | null; conflicts: SemanticConflict[] } {
  if (edits.length === 0) {
    return { mergedContent: baseContent ?? null, conflicts: [] };
  }

  // If all branches made the exact same change (or single branch touched it)
  const first = edits[0];
  if (edits.every((e) => e.content === first.content)) {
    return { mergedContent: first.content, conflicts: [] };
  }

  const conflicts: SemanticConflict[] = [];

  // Delete vs modify conflict
  const deleteEdits = edits.filter((e) => e.content === null);
  const writeEdits = edits.filter((e) => e.content !== null);
  if (deleteEdits.length > 0 && writeEdits.length > 0) {
    conflicts.push({
      kind: 'overlapping_edit',
      file: filePath,
      branchA: deleteEdits[0].branchId,
      branchB: writeEdits[0].branchId,
      details: `File "${filePath}" was deleted in ${deleteEdits[0].branchId} while modified in ${writeEdits[0].branchId}.`,
    });
    return { mergedContent: baseContent ?? writeEdits[0].content, conflicts };
  }

  // Concurrent creation of a brand-new file with differing content
  if (baseContent === undefined) {
    for (let i = 1; i < writeEdits.length; i += 1) {
      if (writeEdits[i].content !== writeEdits[0].content) {
        conflicts.push({
          kind: 'overlapping_edit',
          file: filePath,
          branchA: writeEdits[0].branchId,
          branchB: writeEdits[i].branchId,
          details: `Both ${writeEdits[0].branchId} and ${writeEdits[i].branchId} created new file "${filePath}" with conflicting contents.`,
        });
      }
    }
    return { mergedContent: writeEdits[0].content, conflicts };
  }

  // Compute diff hunks per branch against baseContent
  const branchHunks: DiffHunk[][] = writeEdits.map((e) =>
    computeLineHunks(baseContent, e.content!, e.branchId),
  );

  // Pairwise overlap detection
  for (let i = 0; i < branchHunks.length; i += 1) {
    for (let j = i + 1; j < branchHunks.length; j += 1) {
      for (const hA of branchHunks[i]) {
        for (const hB of branchHunks[j]) {
          if (hunksOverlap(hA, hB) && !sameHunkEffect(hA, hB)) {
            const lineStart = Math.min(hA.baseStart, hB.baseStart) + 1;
            const lineEnd = Math.max(hA.baseEnd, hB.baseEnd, lineStart);
            conflicts.push({
              kind: 'overlapping_edit',
              file: filePath,
              branchA: hA.branchId,
              branchB: hB.branchId,
              details: `Overlapping line edits in "${filePath}" around lines ${lineStart}-${lineEnd} between ${hA.branchId} and ${hB.branchId}.`,
            });
          }
        }
      }
    }
  }

  if (conflicts.length > 0) {
    return { mergedContent: baseContent, conflicts };
  }

  // Deduplicate identical hunks and apply disjoint hunks in ascending base order
  const uniqueHunks: DiffHunk[] = [];
  for (const list of branchHunks) {
    for (const h of list) {
      if (!uniqueHunks.some((existing) => sameHunkEffect(existing, h))) {
        uniqueHunks.push(h);
      }
    }
  }
  uniqueHunks.sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);

  const baseLines = baseContent.split('\n');
  const outLines: string[] = [];
  let cursor = 0;
  for (const h of uniqueHunks) {
    while (cursor < h.baseStart) {
      outLines.push(baseLines[cursor]);
      cursor += 1;
    }
    outLines.push(...h.replacementLines);
    cursor = h.baseEnd;
  }
  while (cursor < baseLines.length) {
    outLines.push(baseLines[cursor]);
    cursor += 1;
  }

  return { mergedContent: outLines.join('\n'), conflicts: [] };
}

// ============================================================================
// 2. AST EXTRACTION (EXPORTS, SIGNATURES, IMPORTS, CALL SITES)
// ============================================================================

function sliceNodeText(code: string, node: t.Node | null | undefined): string {
  if (!node || typeof node.start !== 'number' || typeof node.end !== 'number') {
    return '';
  }
  return code.slice(node.start, node.end).replace(/\s+/g, ' ').trim();
}

function extractTypeAnnotationText(
  code: string,
  annotation: t.Node | null | undefined,
): string {
  if (!annotation || annotation.type !== 'TSTypeAnnotation') return 'any';
  return sliceNodeText(code, annotation.typeAnnotation) || 'any';
}

function extractParams(
  code: string,
  params: Array<t.Identifier | t.Pattern | t.RestElement | t.TSParameterProperty>,
): { params: ParamInfo[]; minArity: number; maxArity: number } {
  const extracted: ParamInfo[] = [];
  let minArity = 0;
  let hasRest = false;

  for (const rawParam of params) {
    const param = rawParam.type === 'TSParameterProperty' ? rawParam.parameter : rawParam;

    if (param.type === 'RestElement') {
      hasRest = true;
      const argName =
        param.argument.type === 'Identifier' ? param.argument.name : sliceNodeText(code, param.argument);
      extracted.push({
        name: `...${argName}`,
        typeText: extractTypeAnnotationText(code, param.typeAnnotation),
        optional: true,
        hasDefault: false,
        rest: true,
      });
    } else if (param.type === 'AssignmentPattern') {
      const left = param.left;
      const name = left.type === 'Identifier' ? left.name : sliceNodeText(code, left);
      const typeAnn =
        left.type === 'Identifier' || left.type === 'ObjectPattern' || left.type === 'ArrayPattern'
          ? left.typeAnnotation
          : null;
      extracted.push({
        name,
        typeText: extractTypeAnnotationText(code, typeAnn),
        optional: true,
        hasDefault: true,
        rest: false,
      });
    } else if (param.type === 'Identifier') {
      const optional = Boolean(param.optional);
      if (!optional) minArity += 1;
      extracted.push({
        name: param.name,
        typeText: extractTypeAnnotationText(code, param.typeAnnotation),
        optional,
        hasDefault: false,
        rest: false,
      });
    } else {
      const optional =
        (param.type === 'ObjectPattern' || param.type === 'ArrayPattern') &&
        Boolean(param.optional);
      if (!optional) minArity += 1;
      const typeAnn =
        param.type === 'ObjectPattern' || param.type === 'ArrayPattern'
          ? param.typeAnnotation
          : null;
      extracted.push({
        name: sliceNodeText(code, param) || 'param',
        typeText: extractTypeAnnotationText(code, typeAnn),
        optional,
        hasDefault: false,
        rest: false,
      });
    }
  }

  return {
    params: extracted,
    minArity,
    maxArity: hasRest ? Number.POSITIVE_INFINITY : extracted.length,
  };
}

function formatCallableSignature(
  name: string,
  params: ParamInfo[],
  returnTypeText: string,
): string {
  const paramStr = params
    .map((p) => `${p.name}${p.optional && !p.rest ? '?' : ''}: ${p.typeText}`)
    .join(', ');
  return `${name}(${paramStr}): ${returnTypeText}`;
}

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: Set<string>,
): string | null {
  if (!specifier.startsWith('.')) return null;
  const dir = path.posix.dirname(fromFile);
  const rawResolved = path.posix.normalize(path.posix.join(dir, specifier));

  const candidates = [rawResolved];
  // Handle ESM `.js` -> `.ts`/`.tsx` mapping
  if (rawResolved.endsWith('.js')) {
    const stem = rawResolved.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.jsx`);
  } else if (rawResolved.endsWith('.mjs')) {
    candidates.push(`${rawResolved.slice(0, -4)}.mts`);
  }

  for (const ext of ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js']) {
    candidates.push(`${rawResolved}${ext}`);
  }

  for (const cand of candidates) {
    if (knownFiles.has(cand)) return cand;
  }

  // Return best normalized candidate even if deleted so broken_import can cite it
  if (rawResolved.endsWith('.js')) {
    return `${rawResolved.slice(0, -3)}.ts`;
  }
  return path.posix.extname(rawResolved) ? rawResolved : `${rawResolved}.ts`;
}

function inferArgumentType(
  arg: t.Expression | t.SpreadElement | t.ArgumentPlaceholder,
  localVarTypes: Map<string, InferredArgType>,
): InferredArgType {
  if (arg.type === 'NumericLiteral') return 'number';
  if (arg.type === 'StringLiteral' || arg.type === 'TemplateLiteral') return 'string';
  if (arg.type === 'BooleanLiteral') return 'boolean';
  if (arg.type === 'ObjectExpression') return 'object';
  if (arg.type === 'ArrayExpression') return 'array';
  if (arg.type === 'NullLiteral') return 'null';
  if (arg.type === 'UnaryExpression' && (arg.operator === '-' || arg.operator === '+')) {
    return arg.argument.type === 'NumericLiteral' ? 'number' : 'unknown';
  }
  if (arg.type === 'Identifier') {
    if (arg.name === 'undefined') return 'undefined';
    return localVarTypes.get(arg.name) ?? 'unknown';
  }
  return 'unknown';
}

function normalizePrimitiveType(typeText: string): InferredArgType | null {
  const clean = typeText.trim().toLowerCase();
  if (clean === 'number') return 'number';
  if (clean === 'string') return 'string';
  if (clean === 'boolean') return 'boolean';
  if (clean === 'null') return 'null';
  if (clean === 'undefined') return 'undefined';
  if (clean.endsWith('[]') || clean.startsWith('array<') || clean.startsWith('readonlyarray<')) {
    return 'array';
  }
  if (clean.startsWith('{') || clean.startsWith('record<')) {
    return 'object';
  }
  return null;
}

function buildSymbolFromDeclaration(
  code: string,
  decl: t.Declaration | t.Expression | null | undefined,
  overrideName?: string,
): ExportedSymbolInfo[] {
  if (!decl) return [];

  if (decl.type === 'FunctionDeclaration') {
    const name = overrideName ?? decl.id?.name ?? 'default';
    const { params, minArity, maxArity } = extractParams(code, decl.params);
    const returnTypeText = extractTypeAnnotationText(code, decl.returnType);
    return [
      {
        name,
        kind: 'function',
        params,
        minArity,
        maxArity,
        returnTypeText,
        signatureText: formatCallableSignature(name, params, returnTypeText),
      },
    ];
  }

  if (decl.type === 'ClassDeclaration') {
    const name = overrideName ?? decl.id?.name ?? 'default';
    const ctor = decl.body.body.find(
      (m): m is t.ClassMethod => m.type === 'ClassMethod' && m.kind === 'constructor',
    );
    const ctorParams = ctor ? extractParams(code, ctor.params) : { params: [], minArity: 0, maxArity: 0 };
    return [
      {
        name,
        kind: 'class',
        params: ctorParams.params,
        minArity: ctorParams.minArity,
        maxArity: ctorParams.maxArity,
        signatureText: `class ${name}(${ctorParams.params.map((p) => `${p.name}: ${p.typeText}`).join(', ')})`,
      },
    ];
  }

  if (decl.type === 'TSInterfaceDeclaration') {
    const name = overrideName ?? decl.id.name;
    const bodyText = sliceNodeText(code, decl.body);
    return [
      {
        name,
        kind: 'interface',
        typeText: bodyText,
        signatureText: `interface ${name} ${bodyText}`,
      },
    ];
  }

  if (decl.type === 'TSTypeAliasDeclaration') {
    const name = overrideName ?? decl.id.name;
    const typeText = sliceNodeText(code, decl.typeAnnotation);
    return [
      {
        name,
        kind: 'type',
        typeText,
        signatureText: `type ${name} = ${typeText}`,
      },
    ];
  }

  if (decl.type === 'VariableDeclaration') {
    const out: ExportedSymbolInfo[] = [];
    for (const d of decl.declarations) {
      if (d.id.type !== 'Identifier') continue;
      const name = overrideName ?? d.id.name;
      if (
        d.init &&
        (d.init.type === 'ArrowFunctionExpression' || d.init.type === 'FunctionExpression')
      ) {
        const { params, minArity, maxArity } = extractParams(code, d.init.params);
        const returnTypeText = extractTypeAnnotationText(code, d.init.returnType);
        out.push({
          name,
          kind: 'function',
          params,
          minArity,
          maxArity,
          returnTypeText,
          signatureText: formatCallableSignature(name, params, returnTypeText),
        });
      } else {
        const typeText = extractTypeAnnotationText(code, d.id.typeAnnotation);
        out.push({
          name,
          kind: 'variable',
          typeText,
          signatureText: `const ${name}: ${typeText}`,
        });
      }
    }
    return out;
  }

  if (decl.type === 'ArrowFunctionExpression' || decl.type === 'FunctionExpression') {
    const name = overrideName ?? 'default';
    const { params, minArity, maxArity } = extractParams(code, decl.params);
    const returnTypeText = extractTypeAnnotationText(code, decl.returnType);
    return [
      {
        name,
        kind: 'function',
        params,
        minArity,
        maxArity,
        returnTypeText,
        signatureText: formatCallableSignature(name, params, returnTypeText),
      },
    ];
  }

  return [];
}

function parseFileAst(
  filePath: string,
  code: string,
  knownFiles: Set<string>,
): FileAstProfile {
  const exportsMap = new Map<string, ExportedSymbolInfo>();
  const imports: ImportBinding[] = [];
  const calls: CallSiteInfo[] = [];

  if (!isCodeFile(filePath)) {
    return { filePath, exports: exportsMap, imports, calls };
  }

  let ast: t.File;
  try {
    ast = parse(code, {
      sourceType: 'module',
      errorRecovery: false,
      plugins: ['typescript', 'jsx', 'decorators-legacy'],
    });
  } catch (err) {
    return {
      filePath,
      parseError: err instanceof Error ? err.message : String(err),
      exports: exportsMap,
      imports,
      calls,
    };
  }

  const localDecls = new Map<string, ExportedSymbolInfo>();
  const localVarTypes = new Map<string, InferredArgType>();

  // First pass: collect top-level local declarations, exports, and imports
  for (const stmt of ast.program.body) {
    if (
      stmt.type === 'FunctionDeclaration' ||
      stmt.type === 'ClassDeclaration' ||
      stmt.type === 'TSInterfaceDeclaration' ||
      stmt.type === 'TSTypeAliasDeclaration' ||
      stmt.type === 'VariableDeclaration'
    ) {
      for (const sym of buildSymbolFromDeclaration(code, stmt)) {
        localDecls.set(sym.name, sym);
        if (sym.kind === 'variable' && sym.typeText) {
          const prim = normalizePrimitiveType(sym.typeText);
          if (prim) localVarTypes.set(sym.name, prim);
        }
      }
    } else if (stmt.type === 'ImportDeclaration') {
      const source = stmt.source.value;
      const resolvedFile = resolveRelativeImport(filePath, source, knownFiles);
      const line = stmt.loc?.start.line ?? 1;
      for (const spec of stmt.specifiers) {
        if (spec.type === 'ImportSpecifier') {
          const importedName =
            spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
          imports.push({
            source,
            resolvedFile,
            importedName,
            localName: spec.local.name,
            isTypeOnly: stmt.importKind === 'type' || spec.importKind === 'type',
            isNamespace: false,
            line,
          });
        } else if (spec.type === 'ImportDefaultSpecifier') {
          imports.push({
            source,
            resolvedFile,
            importedName: 'default',
            localName: spec.local.name,
            isTypeOnly: stmt.importKind === 'type',
            isNamespace: false,
            line,
          });
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          imports.push({
            source,
            resolvedFile,
            importedName: '*',
            localName: spec.local.name,
            isTypeOnly: stmt.importKind === 'type',
            isNamespace: true,
            line,
          });
        }
      }
    } else if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.declaration) {
        for (const sym of buildSymbolFromDeclaration(code, stmt.declaration)) {
          exportsMap.set(sym.name, sym);
          localDecls.set(sym.name, sym);
        }
      } else if (stmt.specifiers.length > 0) {
        for (const spec of stmt.specifiers) {
          if (spec.type === 'ExportSpecifier') {
            const exportedName =
              spec.exported.type === 'Identifier' ? spec.exported.name : spec.exported.value;
            const localName =
              spec.local.type === 'Identifier' ? spec.local.name : spec.local.value;
            const existing = localDecls.get(localName);
            if (existing) {
              exportsMap.set(exportedName, { ...existing, name: exportedName });
            } else {
              exportsMap.set(exportedName, {
                name: exportedName,
                kind: 'reexport',
                signatureText: `export { ${localName} as ${exportedName} }`,
              });
            }
          }
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration;
      if (decl.type === 'Identifier') {
        const existing = localDecls.get(decl.name);
        exportsMap.set(
          'default',
          existing
            ? { ...existing, name: 'default' }
            : { name: 'default', kind: 'variable', signatureText: `export default ${decl.name}` },
        );
      } else if (
        decl.type === 'FunctionDeclaration' ||
        decl.type === 'ClassDeclaration' ||
        decl.type === 'ArrowFunctionExpression' ||
        decl.type === 'FunctionExpression'
      ) {
        for (const sym of buildSymbolFromDeclaration(code, decl, 'default')) {
          exportsMap.set('default', sym);
        }
      } else {
        exportsMap.set('default', {
          name: 'default',
          kind: 'variable',
          signatureText: 'export default <expression>',
        });
      }
    }
  }

  // Second pass: walk full AST to collect CallExpressions & local variable type annotations
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    const typed = node as t.Node & Record<string, unknown>;
    if (typeof typed.type !== 'string') return;

    if (typed.type === 'VariableDeclarator') {
      const vd = typed as t.VariableDeclarator;
      if (vd.id.type === 'Identifier') {
        const annType = normalizePrimitiveType(extractTypeAnnotationText(code, vd.id.typeAnnotation));
        if (annType) {
          localVarTypes.set(vd.id.name, annType);
        } else if (vd.init && vd.init.type !== 'CallExpression') {
          const inferred = inferArgumentType(vd.init as t.Expression, localVarTypes);
          if (inferred !== 'unknown') {
            localVarTypes.set(vd.id.name, inferred);
          }
        }
      }
    }

    if (typed.type === 'CallExpression') {
      const ce = typed as t.CallExpression;
      const line = ce.loc?.start.line ?? 1;
      const hasSpread = ce.arguments.some((a) => a.type === 'SpreadElement');
      const argTypes = ce.arguments.map((a) => inferArgumentType(a, localVarTypes));

      if (ce.callee.type === 'Identifier') {
        calls.push({
          calleeName: ce.callee.name,
          argCount: ce.arguments.length,
          hasSpread,
          argTypes,
          line,
        });
      } else if (
        ce.callee.type === 'MemberExpression' &&
        !ce.callee.computed &&
        ce.callee.object.type === 'Identifier' &&
        ce.callee.property.type === 'Identifier'
      ) {
        calls.push({
          namespaceName: ce.callee.object.name,
          calleeName: ce.callee.property.name,
          argCount: ce.arguments.length,
          hasSpread,
          argTypes,
          line,
        });
      }
    }

    for (const key of Object.keys(typed)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'tokens' || key === 'comments') {
        continue;
      }
      const child = typed[key];
      if (child && typeof child === 'object') {
        visit(child);
      }
    }
  };

  visit(ast.program);
  return { filePath, exports: exportsMap, imports, calls };
}

function hasBreakingSignatureChange(
  baseSym: ExportedSymbolInfo | undefined,
  mergedSym: ExportedSymbolInfo,
): { changed: boolean; reason: string } {
  if (!baseSym) return { changed: false, reason: '' };
  if (baseSym.kind !== mergedSym.kind) {
    return {
      changed: true,
      reason: `Symbol kind changed from ${baseSym.kind} to ${mergedSym.kind}`,
    };
  }
  if (baseSym.kind === 'function' && mergedSym.kind === 'function') {
    const baseMin = baseSym.minArity ?? 0;
    const mergedMin = mergedSym.minArity ?? 0;
    const baseMax = baseSym.maxArity ?? 0;
    const mergedMax = mergedSym.maxArity ?? 0;

    if (mergedMin > baseMin || mergedMax < baseMax) {
      return {
        changed: true,
        reason: `Arity narrowed/changed from ${baseSym.signatureText} to ${mergedSym.signatureText}`,
      };
    }

    const baseParams = baseSym.params ?? [];
    const mergedParams = mergedSym.params ?? [];
    const sharedLen = Math.min(baseParams.length, mergedParams.length);
    for (let i = 0; i < sharedLen; i += 1) {
      if (
        baseParams[i].typeText !== 'any' &&
        mergedParams[i].typeText !== 'any' &&
        baseParams[i].typeText !== mergedParams[i].typeText
      ) {
        return {
          changed: true,
          reason: `Parameter #${i + 1} type changed from "${baseParams[i].typeText}" to "${mergedParams[i].typeText}" (${baseSym.signatureText} -> ${mergedSym.signatureText})`,
        };
      }
    }
  }
  return { changed: false, reason: '' };
}

// ============================================================================
// 3. MAIN SEMANTIC AST 3-WAY MERGER ENTRY POINT
// ============================================================================

export async function runSemanticMerge(
  baseFiles: Record<string, string>,
  branches: BranchDeltaInput[],
): Promise<SemanticMergeReport> {
  const conflicts: SemanticConflict[] = [];
  const mergedFiles: Record<string, string> = { ...baseFiles };

  // Track which branches modified or deleted each file
  const fileContributors = new Map<string, string[]>();
  const fileEdits = new Map<string, Array<{ branchId: string; content: string | null }>>();

  for (const br of branches) {
    for (const [filePath, content] of Object.entries(br.written)) {
      const list = fileEdits.get(filePath) ?? [];
      list.push({ branchId: br.branchId, content });
      fileEdits.set(filePath, list);

      const contribs = fileContributors.get(filePath) ?? [];
      if (!contribs.includes(br.branchId)) contribs.push(br.branchId);
      fileContributors.set(filePath, contribs);
    }
    for (const delPath of br.deleted) {
      const list = fileEdits.get(delPath) ?? [];
      list.push({ branchId: br.branchId, content: null });
      fileEdits.set(delPath, list);

      const contribs = fileContributors.get(delPath) ?? [];
      if (!contribs.includes(br.branchId)) contribs.push(br.branchId);
      fileContributors.set(delPath, contribs);
    }
  }

  // Step 1: 3-way line merge per touched file
  for (const [filePath, edits] of fileEdits.entries()) {
    const baseContent = Object.prototype.hasOwnProperty.call(baseFiles, filePath)
      ? baseFiles[filePath]
      : undefined;
    const res = mergeFileThreeWay(filePath, baseContent, edits);
    conflicts.push(...res.conflicts);
    if (res.mergedContent === null) {
      delete mergedFiles[filePath];
    } else {
      mergedFiles[filePath] = res.mergedContent;
    }
  }

  // Steps 2–4: AST parse, cross-file semantic verification, and esbuild/JSON checks
  const verificationConflicts = await verifyMergedFileSet(
    baseFiles,
    mergedFiles,
    fileContributors,
    branches,
  );
  conflicts.push(...verificationConflicts);

  const uniqueConflicts = deduplicateConflicts(conflicts);
  const passed = uniqueConflicts.length === 0;
  const touchedCount = fileEdits.size;
  const summary = passed
    ? `Semantic AST merge passed cleanly across ${branches.length} branch(es) (${touchedCount} touched file(s), 0 conflicts).`
    : `Semantic AST merge blocked with ${uniqueConflicts.length} conflict(s): ${uniqueConflicts
        .map((c) => `${c.kind} in ${c.file}${c.symbol ? `#${c.symbol}` : ''}`)
        .join('; ')}.`;

  return {
    passed,
    mergedFiles,
    conflicts: uniqueConflicts,
    summary,
  };
}

function deduplicateConflicts(conflicts: SemanticConflict[]): SemanticConflict[] {
  const seen = new Set<string>();
  const uniqueConflicts: SemanticConflict[] = [];
  for (const c of conflicts) {
    const key = `${c.kind}::${c.file}::${c.symbol ?? ''}::${c.branchA}::${c.branchB}::${c.details}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueConflicts.push(c);
    }
  }
  return uniqueConflicts;
}

async function verifyMergedFileSet(
  baseFiles: Record<string, string>,
  mergedFiles: Record<string, string>,
  fileContributors: Map<string, string[]>,
  branches: BranchDeltaInput[],
  reconciledPaths?: Set<string>,
): Promise<SemanticConflict[]> {
  const conflicts: SemanticConflict[] = [];
  const baseFileSet = new Set(Object.keys(baseFiles));
  const mergedFileSet = new Set(Object.keys(mergedFiles));

  const baseProfiles = new Map<string, FileAstProfile>();
  for (const [filePath, code] of Object.entries(baseFiles)) {
    if (isCodeFile(filePath)) {
      baseProfiles.set(filePath, parseFileAst(filePath, code, baseFileSet));
    }
  }

  const mergedProfiles = new Map<string, FileAstProfile>();
  for (const [filePath, code] of Object.entries(mergedFiles)) {
    if (isCodeFile(filePath)) {
      const profile = parseFileAst(filePath, code, mergedFileSet);
      mergedProfiles.set(filePath, profile);
      if (profile.parseError) {
        const contribs = fileContributors.get(filePath) ?? [];
        conflicts.push({
          kind: 'syntax_error',
          file: filePath,
          branchA: contribs[0] ?? 'merged',
          branchB: contribs[1] ?? contribs[0] ?? 'base',
          details: `AST parse error in "${filePath}": ${profile.parseError}`,
        });
      }
    }
  }

  const fallbackBranchA = branches[0]?.branchId ?? 'branch_a';
  const fallbackBranchB = branches[1]?.branchId ?? fallbackBranchA;

  for (const [callerFile, callerProfile] of mergedProfiles.entries()) {
    if (callerProfile.parseError) continue;
    const callerBranches = fileContributors.get(callerFile) ?? [];
    const callerBranchLabel = callerBranches[0] ?? 'base';

    const localImportMap = new Map<string, ImportBinding>();
    const namespaceImportMap = new Map<string, ImportBinding>();

    for (const imp of callerProfile.imports) {
      if (imp.isNamespace) {
        namespaceImportMap.set(imp.localName, imp);
      } else {
        localImportMap.set(imp.localName, imp);
      }

      if (!imp.resolvedFile) continue;

      const targetFile = imp.resolvedFile;
      const targetBranches = fileContributors.get(targetFile) ?? [];
      const targetBranchLabel = targetBranches[0] ?? 'base';

      if (!mergedFileSet.has(targetFile)) {
        conflicts.push({
          kind: 'broken_import',
          file: callerFile,
          symbol: imp.importedName,
          branchA: targetBranchLabel !== 'base' ? targetBranchLabel : fallbackBranchA,
          branchB: callerBranchLabel !== 'base' ? callerBranchLabel : fallbackBranchB,
          details: `"${callerFile}" (line ${imp.line}) imports "${imp.importedName}" from "${imp.source}", but resolved target "${targetFile}" does not exist in merged workspace.`,
        });
        continue;
      }

      if (imp.isNamespace) continue;

      const targetProfile = mergedProfiles.get(targetFile);
      if (targetProfile && !targetProfile.parseError && !targetProfile.exports.has(imp.importedName)) {
        conflicts.push({
          kind: 'broken_import',
          file: callerFile,
          symbol: imp.importedName,
          branchA: targetBranchLabel !== 'base' ? targetBranchLabel : fallbackBranchA,
          branchB: callerBranchLabel !== 'base' ? callerBranchLabel : fallbackBranchB,
          details: `"${callerFile}" (line ${imp.line}) imports "${imp.importedName}" from "${targetFile}", which is no longer exported after merge.`,
        });
      }
    }

    for (const call of callerProfile.calls) {
      let targetFile: string | null = null;
      let exportedName: string | null = null;

      if (call.namespaceName) {
        const nsImp = namespaceImportMap.get(call.namespaceName);
        if (nsImp?.resolvedFile) {
          targetFile = nsImp.resolvedFile;
          exportedName = call.calleeName;
        }
      } else {
        const directImp = localImportMap.get(call.calleeName);
        if (directImp?.resolvedFile) {
          targetFile = directImp.resolvedFile;
          exportedName = directImp.importedName;
        }
      }

      if (!targetFile || !exportedName) continue;

      const targetProfile = mergedProfiles.get(targetFile);
      if (!targetProfile || targetProfile.parseError) continue;

      const targetSym = targetProfile.exports.get(exportedName);
      if (!targetSym) {
        if (call.namespaceName) {
          const targetBranches = fileContributors.get(targetFile) ?? [];
          conflicts.push({
            kind: 'broken_import',
            file: callerFile,
            symbol: exportedName,
            branchA: targetBranches[0] ?? fallbackBranchA,
            branchB: callerBranchLabel !== 'base' ? callerBranchLabel : fallbackBranchB,
            details: `"${callerFile}" (line ${call.line}) calls ${call.namespaceName}.${exportedName}(), but "${targetFile}" does not export "${exportedName}".`,
          });
        }
        continue;
      }

      if (targetSym.kind !== 'function') continue;

      const targetBranches = fileContributors.get(targetFile) ?? [];
      const baseSym = baseProfiles.get(targetFile)?.exports.get(exportedName);
      const branchA = targetBranches[0] ?? fallbackBranchA;
      const branchB =
        callerBranches.find((b) => b !== branchA) ??
        (callerBranchLabel !== 'base' ? callerBranchLabel : fallbackBranchB);

      const minArity = targetSym.minArity ?? 0;
      const maxArity = targetSym.maxArity ?? Number.POSITIVE_INFINITY;

      // 1. Arity mismatch check
      if (!call.hasSpread && (call.argCount < minArity || call.argCount > maxArity)) {
        const expectedRange =
          maxArity === Number.POSITIVE_INFINITY
            ? `at least ${minArity}`
            : minArity === maxArity
              ? `${minArity}`
              : `${minArity}-${maxArity}`;
        const prevSigNote = baseSym ? ` (was ${baseSym.signatureText})` : '';
        conflicts.push({
          kind: 'signature_mismatch',
          file: callerFile,
          symbol: exportedName,
          branchA,
          branchB,
          details: `"${callerFile}" (line ${call.line}) calls ${exportedName}() with ${call.argCount} argument(s), but "${targetFile}" exports ${targetSym.signatureText} expecting ${expectedRange} argument(s)${prevSigNote}.`,
        });
        continue;
      }

      // 2. Concrete primitive parameter type check
      const params = targetSym.params ?? [];
      let typeConflictFound = false;
      for (let i = 0; i < call.argTypes.length && i < params.length; i += 1) {
        if (params[i].rest) break;
        const actual = call.argTypes[i];
        if (actual === 'unknown') continue;
        const expected = normalizePrimitiveType(params[i].typeText);
        if (expected && actual !== expected) {
          if (actual === 'undefined' && params[i].optional) continue;
          conflicts.push({
            kind: 'signature_mismatch',
            file: callerFile,
            symbol: exportedName,
            branchA,
            branchB,
            details: `"${callerFile}" (line ${call.line}) passes "${actual}" as argument #${i + 1} to ${exportedName}(), but "${targetFile}" expects "${params[i].typeText}" (${targetSym.signatureText}).`,
          });
          typeConflictFound = true;
          break;
        }
      }
      if (typeConflictFound) continue;

      // 3. Cross-branch parameter type change check (skip heuristic if callerFile was explicitly reconciled)
      const sigChange = hasBreakingSignatureChange(baseSym, targetSym);
      if (
        sigChange.changed &&
        targetBranches.length > 0 &&
        !callerBranches.some((b) => targetBranches.includes(b)) &&
        !reconciledPaths?.has(callerFile)
      ) {
        conflicts.push({
          kind: 'signature_mismatch',
          file: callerFile,
          symbol: exportedName,
          branchA,
          branchB,
          details: `Cross-file signature break: ${branchA} changed "${targetFile}" export "${exportedName}" (${sigChange.reason}), while "${callerFile}" (line ${call.line}) still calls ${exportedName}() against the prior contract.`,
        });
      }
    }
  }

  // Post-merge syntax/transpile verification across combined file set via esbuild.transform + JSON.parse
  for (const [filePath, content] of Object.entries(mergedFiles)) {
    const ext = path.posix.extname(filePath).toLowerCase();
    const contribs = fileContributors.get(filePath) ?? [];
    const branchA = contribs[0] ?? fallbackBranchA;
    const branchB = contribs[1] ?? (contribs.length === 1 ? 'base' : fallbackBranchB);

    if (ext === '.json') {
      try {
        JSON.parse(content);
      } catch (err) {
        conflicts.push({
          kind: 'syntax_error',
          file: filePath,
          branchA,
          branchB,
          details: `Invalid JSON after merge in "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    } else if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx') {
      const loader = ext.slice(1) as 'ts' | 'tsx' | 'js' | 'jsx';
      try {
        await transform(content, {
          loader,
          sourcefile: filePath,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
        conflicts.push({
          kind: 'syntax_error',
          file: filePath,
          branchA,
          branchB,
          details: `esbuild ${loader} syntax check failed in "${filePath}": ${msg}`,
        });
      }
    }
  }

  return deduplicateConflicts(conflicts);
}

// ============================================================================
// 4. AI SEMANTIC MICRO-RECONCILER (GEMINI-4-HYDROGEN + THINKINGLEVEL.LOW)
// ============================================================================

function normalizeSafeRelPath(rawPath: string): string | null {
  const cleaned = String(rawPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!cleaned || cleaned.includes('\0') || cleaned.startsWith('../') || cleaned.includes('/../') || cleaned === '..') {
    return null;
  }
  const normalized = path.posix.normalize(cleaned);
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

function buildMinimalReconcilePayload(
  report: SemanticMergeReport,
  baseFiles: Record<string, string>,
  branchADelta: Record<string, string>,
  branchBDelta: Record<string, string>,
): ReconcilePromptPayload {
  const involvedFiles = new Set<string>();
  const allKnownFiles = new Set<string>([
    ...Object.keys(baseFiles),
    ...Object.keys(report.mergedFiles),
    ...Object.keys(branchADelta),
    ...Object.keys(branchBDelta),
  ]);

  for (const c of report.conflicts) {
    involvedFiles.add(c.file);
    // Also pull in imported target files when a cross-file import/signature conflict occurs
    const mergedCode = report.mergedFiles[c.file];
    if (mergedCode && isCodeFile(c.file)) {
      const profile = parseFileAst(c.file, mergedCode, allKnownFiles);
      for (const imp of profile.imports) {
        if (imp.resolvedFile && (!c.symbol || imp.importedName === c.symbol || imp.isNamespace)) {
          involvedFiles.add(imp.resolvedFile);
        }
      }
    }
  }

  const symbolSignatures: Record<string, string[]> = {};
  const minimalDiffs: ReconcilePromptPayload['minimalDiffs'] = [];

  for (const filePath of Array.from(involvedFiles).sort()) {
    const baseContent = Object.prototype.hasOwnProperty.call(baseFiles, filePath)
      ? baseFiles[filePath]
      : null;
    const aContent = Object.prototype.hasOwnProperty.call(branchADelta, filePath)
      ? branchADelta[filePath]
      : null;
    const bContent = Object.prototype.hasOwnProperty.call(branchBDelta, filePath)
      ? branchBDelta[filePath]
      : null;
    const currentContent = Object.prototype.hasOwnProperty.call(report.mergedFiles, filePath)
      ? report.mergedFiles[filePath]
      : undefined;

    if (isCodeFile(filePath)) {
      const sigs: string[] = [];
      if (baseContent !== null) {
        const bp = parseFileAst(filePath, baseContent, allKnownFiles);
        for (const sym of bp.exports.values()) {
          sigs.push(`base: ${sym.signatureText}`);
        }
      }
      if (aContent !== null) {
        const ap = parseFileAst(filePath, aContent, allKnownFiles);
        for (const sym of ap.exports.values()) {
          sigs.push(`branchA: ${sym.signatureText}`);
        }
      }
      if (bContent !== null) {
        const bp2 = parseFileAst(filePath, bContent, allKnownFiles);
        for (const sym of bp2.exports.values()) {
          sigs.push(`branchB: ${sym.signatureText}`);
        }
      }
      if (sigs.length > 0) {
        symbolSignatures[filePath] = sigs;
      }
    }

    minimalDiffs.push({
      file: filePath,
      ...(aContent !== null ? { branchADiff: buildUnifiedDiff(filePath, baseContent, aContent) } : {}),
      ...(bContent !== null ? { branchBDiff: buildUnifiedDiff(filePath, baseContent, bContent) } : {}),
      ...(currentContent !== undefined ? { currentContent } : {}),
    });
  }

  return {
    conflicts: report.conflicts,
    symbolSignatures,
    minimalDiffs,
  };
}

/**
 * AI Semantic Micro-Reconciler:
 * When deterministic AST/3-way merge blocks with conflicts (e.g. `signature_mismatch`
 * or `overlapping_edit`), invokes `gemini-4-hydrogen` (`ThinkingLevel.LOW`) with ONLY
 * the conflicting symbol signatures and minimal file diffs, synthesizes reconciled
 * file contents, and re-runs full AST + `esbuild.transform` verification before approving.
 */
export async function reconcileSemanticConflicts(
  report: SemanticMergeReport,
  baseFiles: Record<string, string>,
  branchADelta: Record<string, string>,
  branchBDelta: Record<string, string>,
  options?: ReconcileOptions,
): Promise<SemanticMergeReport> {
  if (report.passed) {
    return report;
  }

  const payload = buildMinimalReconcilePayload(report, baseFiles, branchADelta, branchBDelta);

  let aiResult: {
    resolvable: boolean;
    rationale?: string;
    patchedFiles: Record<string, string>;
  };

  if (options?.reconcilerFn) {
    aiResult = await options.reconcilerFn(payload);
  } else {
    let target: ResolvedLlmTarget;
    try {
      target = resolveLlmTarget({
        apiKey: options?.apiKey,
        nvidiaApiKey: options?.nvidiaApiKey,
      });
    } catch {
      return {
        ...report,
        passed: false,
        reconciledByAi: false,
        reconciliationNote:
          'AI reconciliation skipped because no Gemini or NVIDIA API key was provided via request headers or server environment.',
      };
    }

    const systemInstruction = `You are Rewind's Semantic AST Micro-Reconciler.
Two parallel speculative agent branches produced merge conflicts (such as cross-file signature mismatches, broken imports, or overlapping edits).
Your job is to produce the minimal patched file contents that satisfy BOTH branches' intents cleanly:
- Preserve all new exports, parameters, and features introduced by Branch A and Branch B.
- When Branch A updates a function signature (e.g. adds a required parameter like regionTaxRate) and Branch B calls the old signature, update the caller(s) cleanly (passing sensible parameters or forwarding new parameters) while keeping Branch A's new signature intact.
- When both branches edit the same lines (e.g. JSON config or code), combine both changes without dropping either intent.
- Return valid TypeScript / JavaScript / JSON that passes strict syntax and AST arity/type checks.
- Return ONLY files that need patching inside patchedFiles.`;

    const promptText = `Reconcile the following merge conflicts using ONLY the conflicting symbol signatures and minimal file diffs below.

CONFLICTS:
${JSON.stringify(payload.conflicts, null, 2)}

EXPORTED SYMBOL SIGNATURES:
${JSON.stringify(payload.symbolSignatures, null, 2)}

MINIMAL FILE DIFFS & CURRENT CONTENTS:
${JSON.stringify(payload.minimalDiffs, null, 2)}`;

    try {
      const parsed = await generateStructuredJson<{
        resolvable?: boolean;
        rationale?: string;
        patchedFiles?: Array<{ path?: string; content?: string }>;
      }>(target, {
        systemInstruction,
        prompt: promptText,
        schemaName: 'semantic_reconcile_response',
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            resolvable: {
              type: Type.BOOLEAN,
              description: 'True if the conflicts can be cleanly resolved satisfying both branches.',
            },
            rationale: {
              type: Type.STRING,
              description: 'Concise 1-2 sentence explanation of how the conflict was reconciled.',
            },
            patchedFiles: {
              type: Type.ARRAY,
              description: 'List of complete patched file contents needed to resolve the conflicts.',
              items: {
                type: Type.OBJECT,
                properties: {
                  path: {
                    type: Type.STRING,
                    description: 'Relative workspace path (e.g. src/checkout.ts).',
                  },
                  content: {
                    type: Type.STRING,
                    description: 'Complete UTF-8 patched file content.',
                  },
                },
                required: ['path', 'content'],
              },
            },
          },
          required: ['resolvable', 'rationale', 'patchedFiles'],
        },
        jsonSchema: {
          type: 'object',
          properties: {
            resolvable: { type: 'boolean' },
            rationale: { type: 'string' },
            patchedFiles: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  content: { type: 'string' },
                },
                required: ['path', 'content'],
                additionalProperties: false,
              },
            },
          },
          required: ['resolvable', 'rationale', 'patchedFiles'],
          additionalProperties: false,
        },
      });

      const patchedMap: Record<string, string> = {};
      if (Array.isArray(parsed.patchedFiles)) {
        for (const item of parsed.patchedFiles) {
          if (item && typeof item.path === 'string' && typeof item.content === 'string') {
            patchedMap[item.path] = item.content;
          }
        }
      }

      aiResult = {
        resolvable: Boolean(parsed.resolvable) && Object.keys(patchedMap).length > 0,
        rationale: typeof parsed.rationale === 'string' ? parsed.rationale : undefined,
        patchedFiles: patchedMap,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ...report,
        passed: false,
        reconciledByAi: false,
        reconciliationNote: `AI reconciliation failed: ${errMsg}`,
      };
    }
  }

  if (!aiResult.resolvable || Object.keys(aiResult.patchedFiles).length === 0) {
    return {
      ...report,
      passed: false,
      reconciledByAi: false,
      reconciliationNote:
        aiResult.rationale ?? 'AI micro-reconciler determined conflicts are not safely auto-resolvable.',
    };
  }

  // Apply validated patched files onto candidate mergedFiles
  const candidateMerged: Record<string, string> = { ...report.mergedFiles };
  const reconciledPaths = new Set<string>();
  const allowedPaths = new Set<string>([
    ...Object.keys(baseFiles),
    ...Object.keys(report.mergedFiles),
    ...Object.keys(branchADelta),
    ...Object.keys(branchBDelta),
  ]);

  for (const [rawPath, content] of Object.entries(aiResult.patchedFiles)) {
    const safePath = normalizeSafeRelPath(rawPath);
    if (!safePath || !allowedPaths.has(safePath)) {
      return {
        ...report,
        passed: false,
        reconciledByAi: false,
        reconciliationNote: `AI micro-reconciler proposed disallowed or out-of-scope file path "${rawPath}".`,
      };
    }
    candidateMerged[safePath] = content;
    reconciledPaths.add(safePath);
  }

  // Re-run deterministic AST + cross-file + esbuild.transform verification on synthesized files
  const branchAId = options?.branchAId ?? report.conflicts[0]?.branchA ?? 'branch_a';
  const branchBId = options?.branchBId ?? report.conflicts[0]?.branchB ?? 'branch_b';
  const branchInputs: BranchDeltaInput[] = options?.allBranchDeltas ?? [
    { branchId: branchAId, written: branchADelta, deleted: [] },
    { branchId: branchBId, written: branchBDelta, deleted: [] },
  ];

  const fileContributors = new Map<string, string[]>();
  for (const br of branchInputs) {
    for (const p of Object.keys(br.written)) {
      const list = fileContributors.get(p) ?? [];
      if (!list.includes(br.branchId)) list.push(br.branchId);
      fileContributors.set(p, list);
    }
    for (const p of br.deleted) {
      const list = fileContributors.get(p) ?? [];
      if (!list.includes(br.branchId)) list.push(br.branchId);
      fileContributors.set(p, list);
    }
  }
  for (const p of reconciledPaths) {
    const list = fileContributors.get(p) ?? [];
    if (!list.includes('ai_reconciler')) list.push('ai_reconciler');
    fileContributors.set(p, list);
  }

  const remainingConflicts = await verifyMergedFileSet(
    baseFiles,
    candidateMerged,
    fileContributors,
    branchInputs,
    reconciledPaths,
  );

  if (remainingConflicts.length === 0) {
    const patchedList = Array.from(reconciledPaths).sort().join(', ');
    const note = aiResult.rationale
      ? `${aiResult.rationale} (Patched: ${patchedList})`
      : `Reconciled ${report.conflicts.length} conflict(s) across ${patchedList} and verified via AST + esbuild.`;
    return {
      passed: true,
      mergedFiles: candidateMerged,
      conflicts: [],
      reconciledByAi: true,
      reconciliationNote: note,
      summary: `AI Semantic Micro-Reconciler resolved ${report.conflicts.length} conflict(s) (${patchedList}) and passed AST + esbuild verification.`,
    };
  }

  return {
    passed: false,
    mergedFiles: report.mergedFiles,
    conflicts: remainingConflicts,
    reconciledByAi: false,
    reconciliationNote: `AI reconciliation patch still failed AST/esbuild verification (${remainingConflicts.length} remaining conflict(s)).`,
    summary: `Semantic AST merge blocked after AI reconciliation attempt with ${remainingConflicts.length} remaining conflict(s): ${remainingConflicts
      .map((c) => `${c.kind} in ${c.file}${c.symbol ? `#${c.symbol}` : ''}`)
      .join('; ')}.`,
  };
}
