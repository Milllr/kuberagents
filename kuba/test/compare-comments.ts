import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { findComments, languageOf } from '../core/comments.ts';

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
const MAX_FILES = 20_000;
const MAX_CHARACTERS = 300_000;
const SAMPLES = 10;
const PYTHON_REFERENCE = [
  'import json, sys, tokenize',
  'found = {}',
  'for name in sys.stdin.read().split("\\0"):',
  '    try:',
  '        with open(name, "rb") as handle:',
  '            found[name] = sorted({token.start[0] for token in tokenize.tokenize(handle.readline) if token.type == tokenize.COMMENT})',
  '    except Exception:',
  '        pass',
  'print(json.dumps(found))',
].join('\n');

function filesUnder(folder, found = []) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (found.length >= MAX_FILES) break;
    const full = path.join(folder, entry.name);
    if (entry.isDirectory() && entry.name !== '.git') filesUnder(full, found);
    else if (entry.isFile() && (SCRIPT_FILE.test(entry.name) || entry.name.endsWith('.py'))) found.push(full);
  }
  return found;
}

function readSource(file) {
  const source = fs.readFileSync(file, 'utf8');
  return source.length > MAX_CHARACTERS ? null : source;
}

function loadTypescript(folders) {
  for (const folder of folders) {
    try {
      const ts = createRequire(path.join(path.resolve(folder), 'package.json'))('typescript');
      if (typeof ts.createSourceFile === 'function') return ts;
    } catch {
      continue;
    }
  }
  return null;
}

function typescriptLines(ts, file, source) {
  const kinds = { '.tsx': ts.ScriptKind.TSX, '.jsx': ts.ScriptKind.JSX };
  const extension = path.extname(file);
  const kind = kinds[extension] ?? (extension.endsWith('ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const lines = new Set();
  const visit = (node) => {
    const children = node.getChildren(tree);
    if (!children.length || node.kind === ts.SyntaxKind.EndOfFileToken) {
      const ranges = [...(ts.getLeadingCommentRanges(source, node.pos) ?? []), ...(ts.getTrailingCommentRanges(source, node.end) ?? [])];
      for (const range of ranges) lines.add(tree.getLineAndCharacterOfPosition(range.pos).line + 1);
    }
    for (const child of children) visit(child);
  };
  visit(tree);
  return lines;
}

function pythonLines(files) {
  for (const python of ['python3', 'python']) {
    const result = spawnSync(python, ['-c', PYTHON_REFERENCE], { input: files.join('\0'), encoding: 'utf8', maxBuffer: 1 << 30 });
    if (result.status === 0) return JSON.parse(result.stdout);
  }
  return null;
}

function tally(name) {
  return { name, files: 0, same: 0, onlyKuba: 0, onlyReference: 0, samples: [] };
}

function compare(totals, file, source, kubaLines, referenceLines) {
  totals.files += 1;
  const note = (side, line) => totals.samples.length < SAMPLES && totals.samples.push(`${side} ${file}:${line}: ${source.split('\n')[line - 1].trim().slice(0, 120)}`);
  for (const line of kubaLines) {
    if (referenceLines.has(line)) {
      totals.same += 1;
    } else {
      totals.onlyKuba += 1;
      note('only kuba', line);
    }
  }
  for (const line of referenceLines) {
    if (kubaLines.has(line)) continue;
    totals.onlyReference += 1;
    note('only reference', line);
  }
}

function report(totals) {
  console.log(`${totals.name}: ${totals.files} files, ${totals.same} comment lines found by both, ${totals.onlyKuba} only by kuba, ${totals.onlyReference} only by the reference`);
  for (const sample of totals.samples) console.log(`  ${sample}`);
  return totals.onlyKuba + totals.onlyReference === 0;
}

const folder = process.argv[2];
if (!folder) {
  console.log("usage: node kuba/test/compare-comments.ts <folder>\nCompares the comment lines kuba finds with the TypeScript compiler and with Python's tokenizer.");
  process.exit(2);
}
const files = filesUnder(folder);
let agreed = true;
const ts = loadTypescript([folder, process.cwd()]);
const scripts = files.filter((file) => SCRIPT_FILE.test(file) && !file.endsWith('.d.ts'));
if (ts && scripts.length) {
  const totals = tally(`JavaScript and TypeScript (TypeScript ${ts.version})`);
  for (const file of scripts) {
    const source = readSource(file);
    if (source === null) continue;
    let reference;
    try {
      reference = typescriptLines(ts, file, source);
    } catch {
      continue;
    }
    compare(totals, file, source, new Set(findComments(source, languageOf(file)).map((comment) => comment.start)), reference);
  }
  agreed = report(totals) && agreed;
} else if (scripts.length) {
  console.log('JavaScript and TypeScript: skipped. This needs the typescript package with its JavaScript API (version 5 or 6), installed in that folder or the one you run from: npm install --no-save typescript@5');
}
const pythonFiles = files.filter((file) => file.endsWith('.py'));
const pythonReference = pythonFiles.length ? pythonLines(pythonFiles) : null;
if (pythonReference) {
  const totals = tally('Python (tokenize)');
  for (const [file, lines] of Object.entries(pythonReference)) {
    const source = readSource(file);
    if (source === null) continue;
    compare(totals, file, source, new Set(findComments(source, languageOf(file)).map((comment) => comment.start)), new Set(lines));
  }
  agreed = report(totals) && agreed;
} else if (pythonFiles.length) {
  console.log('Python: skipped, no python3 or python on the PATH');
}
process.exitCode = agreed ? 0 : 1;
