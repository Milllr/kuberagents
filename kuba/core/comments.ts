const IDENTIFIER = /[\p{L}\p{N}_$]/u;
const REGEX_AFTER_CHARACTERS = '(,=:[!&|?{;+-*%~^>';
const JSX_TAG_BEFORE = /(?:^|[^\w$.\])])<\/?(?:[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?)?>$/;
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const RUBY_REGEX_WORDS = new Set(['if', 'elsif', 'unless', 'while', 'until', 'when', 'and', 'or', 'not', 'return', 'puts', 'then', 'in']);
const WORD_START = /[\s;&|]/;

type Heredoc = 'shell' | 'ruby' | 'php';

type Syntax = {
  line?: string[];
  lineAfter?: RegExp;
  jsxText?: boolean;
  block?: [open: string, close: string][];
  quotes?: string[];
  rawQuotes?: string[];
  templates?: boolean;
  regex?: boolean;
  regexWords?: Set<string>;
  chars?: boolean;
  multiline?: string[];
  verbatim?: boolean;
  nested?: boolean;
  cppRaw?: boolean;
  rustRaw?: boolean;
  rawBackticks?: boolean;
  spanLines?: boolean;
  attributes?: boolean;
  heredoc?: Heredoc;
  escape?: string | null;
  escapeOutside?: string;
  doubled?: boolean;
  wordStart?: boolean;
  beginEnd?: boolean;
  hereStrings?: boolean;
  prefixes?: boolean;
  longBrackets?: boolean;
};

export type Comment = { start: number; end: number; text: string };

const C_FAMILY: Syntax = { line: ['//'], block: [['/*', '*/']], quotes: ['"'], chars: true };
const PHP_REGION = /<\?(?:php\b|=)?([\s\S]*?)(?:\?>|$(?![\s\S]))/g;
const GENERATED_MARKER = /^(?:\/\/|\/\*|\*|#|--|<!--|;).*(?:@generated\b|\bDO NOT EDIT\b)/;

const SYNTAX: Record<string, Syntax> = {
  js: { line: ['//'], lineAfter: /[^:]/, jsxText: true, block: [['/*', '*/']], quotes: ['"', "'"], templates: true, regex: true },
  c: { ...C_FAMILY, cppRaw: true },
  java: { ...C_FAMILY, multiline: ['"""'] },
  csharp: { ...C_FAMILY, multiline: ['"""'], verbatim: true },
  kotlin: { ...C_FAMILY, multiline: ['"""'], nested: true },
  swift: { line: ['//'], block: [['/*', '*/']], quotes: ['"'], multiline: ['"""'], nested: true },
  go: { ...C_FAMILY, rawBackticks: true },
  rust: { ...C_FAMILY, nested: true, rustRaw: true },
  dart: { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'"], multiline: ['"""', "'''"] },
  php: { line: ['//', '#'], block: [['/*', '*/']], quotes: ['"', "'"], spanLines: true, attributes: true, heredoc: 'php' },
  zig: { line: ['//'], quotes: ['"'], chars: true },
  css: { block: [['/*', '*/']], quotes: ['"', "'"] },
  scss: { line: ['//'], lineAfter: /[\s;{}]/, block: [['/*', '*/']], quotes: ['"', "'"] },
  python: { line: ['#'], quotes: ['"', "'"], multiline: ['"""', "'''"], prefixes: true },
  shell: { line: ['#'], wordStart: true, quotes: ['"', "'", '`'], rawQuotes: ["'"], spanLines: true, heredoc: 'shell', escapeOutside: '\\' },
  ruby: { line: ['#'], quotes: ['"', "'", '`'], spanLines: true, heredoc: 'ruby', beginEnd: true, regex: true, regexWords: RUBY_REGEX_WORDS },
  powershell: { line: ['#'], wordStart: true, block: [['<#', '#>']], quotes: ['"', "'"], rawQuotes: ["'"], escape: '`', doubled: true, spanLines: true, hereStrings: true },
  sql: { line: ['--'], block: [['/*', '*/']], quotes: ["'", '"'], escape: null, doubled: true, spanLines: true },
  lua: { line: ['--'], quotes: ['"', "'"], longBrackets: true },
  elixir: { line: ['#'], quotes: ['"', "'"], multiline: ['"""', "'''"], spanLines: true },
  r: { line: ['#'], quotes: ['"', "'"], spanLines: true },
};

const EXTENSIONS: Record<string, string[]> = {
  js: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'],
  c: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'm', 'mm', 'sol', 'proto'],
  java: ['java'],
  csharp: ['cs'],
  kotlin: ['kt', 'kts', 'scala'],
  swift: ['swift'],
  go: ['go'],
  rust: ['rs'],
  dart: ['dart', 'groovy', 'gradle'],
  php: ['php'],
  zig: ['zig'],
  css: ['css'],
  scss: ['scss', 'less'],
  python: ['py', 'pyi'],
  shell: ['sh', 'bash', 'zsh'],
  ruby: ['rb', 'rake'],
  powershell: ['ps1', 'psm1', 'psd1'],
  sql: ['sql'],
  lua: ['lua'],
  elixir: ['ex', 'exs'],
  r: ['r'],
  markup: ['vue', 'svelte', 'astro'],
};

const LANGUAGE_BY_EXTENSION = new Map(Object.entries(EXTENSIONS).flatMap(([language, extensions]) => extensions.map((extension) => [extension, language] as const)));

const HEREDOC: Record<Heredoc, RegExp> = {
  shell: /<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/y,
  ruby: /<<([-~]?)(['"]?)([A-Z_][A-Z0-9_]*)\2/y,
  php: /<<<()\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/y,
};

const DIRECTIVES = [
  /^#!/,
  /^\/\/\/\s*<(reference|amd-module|amd-dependency)\b/,
  /^\/[/*]\s*(eslint|global|exported|jshint)\b/,
  /^<!--\s*(eslint-(disable|enable)|svelte-ignore|prettier-ignore)\b/,
  /@(vitest|jest)-environment\b/,
  /@ts-(expect-error|ignore|nocheck|check)\b/,
  /\b(prettier|biome|deno-lint|oxlint|dprint)-ignore\b/,
  /\bstylelint-(disable|enable)/,
  /\b(istanbul|c8|v8)\s+ignore\b/,
  /[#@]__(PURE|NO_SIDE_EFFECTS)__/,
  /\bwebpack[A-Z]\w*\s*:/,
  /@vite-ignore\b/,
  /@jsx(ImportSource|Frag|Runtime)?\b/,
  /@(license|preserve)\b/,
  /^\/\*!/,
  /[#@]\s*source(Mapping)?URL=/,
  /^#\s*(type:|noqa\b|pragma\b|pylint:|mypy:|pyright:|ruff:|fmt:|isort:|nosec\b)/,
  /^#.*-\*-\s*coding[:=]/,
  /^#\s*coding[:=]/,
  /^#\s*frozen_string_literal:/,
  /^#\s*shellcheck\s/,
  /^#requires\b/i,
  /rubocop:(disable|enable|todo)\b/,
  /^\/\/go:\w+/,
  /^\/\/\s*\+build\b/,
  /^\/\/\s*nolint\b/,
  /^\/\/(export|line)\s/,
  /\bNOLINT(NEXTLINE|BEGIN|END)?\b/,
  /^\/\/\s*swiftlint:/,
  /^--\s*\+migrate\b/,
  /^--\s*migrate:(up|down)\b/,
  /SPDX-License-Identifier:/,
  /Code generated .* DO NOT EDIT\.$/,
];

const INTERPRETERS: [program: RegExp, language: string][] = [
  [/^(?:ba|z|da|k|)sh$/, 'shell'],
  [/^python[\d.]*$/, 'python'],
  [/^(?:node|deno|bun|tsx|ts-node)$/, 'js'],
  [/^ruby$/, 'ruby'],
  [/^pwsh$/, 'powershell'],
  [/^lua[\d.]*$/, 'lua'],
  [/^elixir$/, 'elixir'],
  [/^Rscript$/, 'r'],
  [/^php$/, 'php'],
];

function languageOfShebang(source: string): string | null {
  const line = /^#!\s*(\S+)(?:\s+(?:-\S+\s+)*(\S+))?/.exec(source)?.slice(1) ?? [];
  const program = line[0]?.split('/').pop() === 'env' ? line[1] : line[0]?.split('/').pop();
  return INTERPRETERS.find(([pattern]) => program && pattern.test(program))?.[1] ?? null;
}

export function languageOf(file: string, source = ''): string | null {
  const extension = /(?:^|[\\/])[^\\/]*\.([^./\\]+)$/.exec(file)?.[1]?.toLowerCase();
  if (extension) return LANGUAGE_BY_EXTENSION.get(extension) ?? null;
  return languageOfShebang(source);
}

export function isDirective(text: string): boolean {
  return DIRECTIVES.some((pattern) => pattern.test(text));
}

export function isGenerated(source: string): boolean {
  return source.split('\n', 10).some((line) => GENERATED_MARKER.test(line.trim()));
}

function lineLocator(source: string): (offset: number) => number {
  const starts = [0];
  for (let index = 0; index < source.length; index++) if (source[index] === '\n') starts.push(index + 1);
  return (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

function scanCode(source: string, syntax: Syntax): Comment[] {
  const lineAt = lineLocator(source);
  const comments: Comment[] = [];
  const templateDepths: number[] = [];
  const pendingHeredocs: { terminator: string; indented: boolean }[] = [];
  const length = source.length;
  let index = 0;
  let previous = '';
  let previousWord = '';

  const at = (text: string) => source.startsWith(text, index);
  const lineEnd = (from: number) => {
    const found = source.indexOf('\n', from);
    return found === -1 ? length : found;
  };
  const record = (from: number, to: number) => {
    comments.push({ start: lineAt(from), end: lineAt(Math.max(from, to - 1)), text: (source.slice(from, to).split('\n')[0] ?? '').trim() });
  };

  const skipDelimited = (open: string, close: string, { escape = '\\', doubled = false, spanLines = true }: { escape?: string | null; doubled?: boolean; spanLines?: boolean } = {}) => {
    index += open.length;
    while (index < length) {
      if (escape && source[index] === escape) {
        index += 2;
        continue;
      }
      if (at(close)) {
        if (doubled && source.startsWith(close + close, index)) {
          index += close.length * 2;
          continue;
        }
        index += close.length;
        return;
      }
      if (source[index] === '\n' && !spanLines) return;
      index += 1;
    }
  };

  const skipTemplate = () => {
    while (index < length) {
      const character = source[index];
      if (character === '\\') {
        index += 2;
      } else if (character === '`') {
        index += 1;
        return;
      } else if (character === '$' && source[index + 1] === '{') {
        index += 2;
        templateDepths.push(0);
        return;
      } else {
        index += 1;
      }
    }
  };

  const skipRegex = () => {
    let inClass = false;
    index += 1;
    while (index < length && source[index] !== '\n') {
      const character = source[index];
      if (character === '\\') {
        index += 2;
        continue;
      }
      index += 1;
      if (inClass && character === ']') inClass = false;
      else if (!inClass && character === '[') inClass = true;
      else if (!inClass && character === '/') break;
    }
    while (index < length && /[a-z]/i.test(source[index] ?? '')) index += 1;
  };

  const closesHeredoc = (line: string, terminator: string) => {
    if (line === terminator) return true;
    return syntax.heredoc === 'php' && line.startsWith(terminator) && !IDENTIFIER.test(line[terminator.length] ?? '');
  };

  const skipHeredocBodies = () => {
    for (const { terminator, indented } of pendingHeredocs.splice(0)) {
      while (index < length) {
        const end = lineEnd(index);
        const line = source.slice(index, end).replace(/\r$/, '');
        index = end + 1;
        if (closesHeredoc(indented ? line.trimStart() : line, terminator)) break;
      }
    }
  };

  const blockEnd = (open: string, close: string) => {
    if (!syntax.nested) {
      const found = source.indexOf(close, index + open.length);
      return found === -1 ? length : found + close.length;
    }
    let depth = 0;
    let cursor = index;
    while (cursor < length) {
      if (source.startsWith(open, cursor)) {
        depth += 1;
        cursor += open.length;
      } else if (source.startsWith(close, cursor)) {
        depth -= 1;
        cursor += close.length;
        if (depth === 0) return cursor;
      } else {
        cursor += 1;
      }
    }
    return length;
  };

  const lineCommentStartsHere = (opener: string) => {
    if (!at(opener)) return false;
    if (opener === '#' && syntax.attributes && at('#[')) return false;
    if (syntax.lineAfter && index > 0 && !syntax.lineAfter.test(source[index - 1] ?? '')) return false;
    if (syntax.jsxText && source[index - 1] === '>' && JSX_TAG_BEFORE.test(source.slice(source.lastIndexOf('\n', index - 1) + 1, index))) return false;
    if (syntax.wordStart && index > 0 && !WORD_START.test(source[index - 1] ?? '')) return false;
    return true;
  };

  const regexWords = syntax.regexWords ?? REGEX_AFTER_WORDS;
  const regexAllowed = () => previous === '' || REGEX_AFTER_CHARACTERS.includes(previous) || (previous === 'word' && regexWords.has(previousWord));

  while (index < length) {
    const character = source[index] ?? '';
    if (character === '\n') {
      index += 1;
      if (pendingHeredocs.length) skipHeredocBodies();
      continue;
    }
    if (character === ' ' || character === '\t' || character === '\r' || character === '\f') {
      index += 1;
      continue;
    }
    if (syntax.escapeOutside && character === syntax.escapeOutside) {
      index += 2;
      previous = 'word';
      continue;
    }
    if (syntax.beginEnd && at('=begin') && (index === 0 || source[index - 1] === '\n')) {
      const close = source.indexOf('\n=end', index);
      const end = close === -1 ? length : lineEnd(close + 1);
      record(index, end);
      index = end;
      continue;
    }
    if (syntax.longBrackets) {
      const opener = /--\[(=*)\[/y;
      opener.lastIndex = index;
      const match = opener.exec(source);
      if (match) {
        const close = `]${match[1]}]`;
        const found = source.indexOf(close, opener.lastIndex);
        const end = found === -1 ? length : found + close.length;
        record(index, end);
        index = end;
        continue;
      }
      const longString = /\[(=*)\[/y;
      longString.lastIndex = index;
      const stringMatch = longString.exec(source);
      if (stringMatch) {
        const found = source.indexOf(`]${stringMatch[1]}]`, longString.lastIndex);
        index = found === -1 ? length : found + (stringMatch[1] ?? '').length + 2;
        previous = 'word';
        continue;
      }
    }
    const block = (syntax.block ?? []).find(([open]) => at(open));
    if (block) {
      const end = blockEnd(block[0], block[1]);
      record(index, end);
      index = end;
      continue;
    }
    const lineOpener = (syntax.line ?? []).find(lineCommentStartsHere);
    if (lineOpener) {
      const end = lineEnd(index);
      record(index, end);
      index = end;
      continue;
    }
    if (syntax.heredoc && at('<<')) {
      const pattern = HEREDOC[syntax.heredoc];
      pattern.lastIndex = index;
      const match = syntax.heredoc === 'shell' && at('<<<') ? null : pattern.exec(source);
      if (match) {
        pendingHeredocs.push({ terminator: match[3] ?? '', indented: syntax.heredoc === 'php' || match[1] !== '' });
        index = pattern.lastIndex;
        previous = 'word';
        continue;
      }
    }
    if (syntax.hereStrings && (at('@"') || at("@'")) && /^\r?\n/.test(source.slice(index + 2, index + 4))) {
      const close = `\n${source[index + 1]}@`;
      const found = source.indexOf(close, index + 2);
      index = found === -1 ? length : found + close.length;
      previous = 'word';
      continue;
    }
    if (syntax.verbatim) {
      const verbatim = /(?:\$@|@\$|@)"/y;
      verbatim.lastIndex = index;
      if (verbatim.exec(source)) {
        skipDelimited(source.slice(index, verbatim.lastIndex), '"', { escape: null, doubled: true });
        previous = 'word';
        continue;
      }
    }
    if (syntax.cppRaw && !IDENTIFIER.test(source[index - 1] ?? ' ')) {
      const raw = /(?:u8|[uUL])?R"([^\s()\\]{0,16})\(/y;
      raw.lastIndex = index;
      const match = raw.exec(source);
      if (match) {
        const close = `)${match[1]}"`;
        const found = source.indexOf(close, raw.lastIndex);
        index = found === -1 ? length : found + close.length;
        previous = 'word';
        continue;
      }
    }
    if (syntax.rustRaw && !IDENTIFIER.test(source[index - 1] ?? ' ')) {
      const raw = /b?r(#*)"/y;
      raw.lastIndex = index;
      const match = raw.exec(source);
      if (match) {
        skipDelimited(match[0], `"${match[1]}`, { escape: null });
        previous = 'word';
        continue;
      }
    }
    if (syntax.prefixes && !IDENTIFIER.test(source[index - 1] ?? ' ')) {
      const prefixed = /(?:[rR][bBfF]?|[bBfF][rR]?|[uU])(?=["'])/y;
      prefixed.lastIndex = index;
      const match = prefixed.exec(source);
      if (match) {
        index = prefixed.lastIndex;
        const quote = (syntax.multiline ?? []).find(at) ?? source[index] ?? '';
        skipDelimited(quote, quote, { spanLines: quote.length === 3 });
        previous = 'word';
        continue;
      }
    }
    const tripleQuote = (syntax.multiline ?? []).find(at);
    if (tripleQuote) {
      skipDelimited(tripleQuote, tripleQuote, { escape: syntax.escape === undefined ? '\\' : syntax.escape });
      previous = 'word';
      continue;
    }
    if (syntax.templates && character === '`') {
      index += 1;
      skipTemplate();
      previous = 'word';
      continue;
    }
    if (syntax.rawBackticks && character === '`') {
      skipDelimited('`', '`', { escape: null });
      previous = 'word';
      continue;
    }
    if ((syntax.quotes ?? []).includes(character)) {
      const raw = (syntax.rawQuotes ?? []).includes(character);
      const escape = raw ? null : syntax.escape === undefined ? '\\' : syntax.escape;
      skipDelimited(character, character, { escape, doubled: Boolean(syntax.doubled), spanLines: Boolean(syntax.spanLines) });
      previous = 'word';
      continue;
    }
    if (syntax.chars && character === "'") {
      const literal = /'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/y;
      literal.lastIndex = index;
      index = literal.exec(source) ? literal.lastIndex : index + 1;
      previous = 'word';
      continue;
    }
    if (syntax.regex && character === '/' && regexAllowed()) {
      skipRegex();
      previous = 'word';
      continue;
    }
    if (syntax.templates && character === '{' && templateDepths.length) templateDepths.push((templateDepths.pop() ?? 0) + 1);
    if (syntax.templates && character === '}' && templateDepths.length) {
      if (templateDepths.at(-1) === 0) {
        templateDepths.pop();
        index += 1;
        skipTemplate();
        previous = 'word';
        continue;
      }
      templateDepths.push((templateDepths.pop() ?? 0) - 1);
    }
    if (IDENTIFIER.test(character)) {
      const start = index;
      while (index < length && IDENTIFIER.test(source[index] ?? '')) index += 1;
      previousWord = previous === '.' ? '' : source.slice(start, index);
      previous = 'word';
      continue;
    }
    previous = character;
    index += 1;
  }
  return comments;
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function scanMarkup(source: string): Comment[] {
  const comments: Comment[] = [];
  let masked = source;
  const embedded = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  for (const match of source.matchAll(embedded)) {
    const contentStart = match.index + match[0].indexOf('>') + 1;
    const content = match[3] ?? '';
    const language = match[1]?.toLowerCase() === 'style' ? (/lang=["'](scss|less)["']/.test(match[2] ?? '') ? 'scss' : 'css') : 'js';
    const offset = source.slice(0, contentStart).split('\n').length - 1;
    for (const comment of scanCode(content, SYNTAX[language] ?? {})) comments.push({ ...comment, start: comment.start + offset, end: comment.end + offset });
    masked = masked.slice(0, contentStart) + blank(content) + masked.slice(contentStart + content.length);
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  if (frontmatter) {
    for (const comment of scanCode(frontmatter[1] ?? '', SYNTAX.js ?? {})) comments.push({ ...comment, start: comment.start + 1, end: comment.end + 1 });
    masked = blank(frontmatter[0]) + masked.slice(frontmatter[0].length);
  }
  comments.push(...htmlComments(masked));
  return comments.sort((a, b) => a.start - b.start);
}

function htmlComments(masked: string): Comment[] {
  const lineAt = lineLocator(masked);
  return [...masked.matchAll(/<!--[\s\S]*?(?:-->|$)/g)].map((match) => ({ start: lineAt(match.index), end: lineAt(match.index + match[0].length - 1), text: (match[0].split('\n')[0] ?? '').trim() }));
}

function scanPhp(source: string): Comment[] {
  let code = blank(source);
  let markup = source;
  for (const match of source.matchAll(PHP_REGION)) {
    const inner = match[1] ?? '';
    const contentStart = match.index + match[0].length - inner.length - (match[0].endsWith('?>') ? 2 : 0);
    code = code.slice(0, contentStart) + inner + code.slice(contentStart + inner.length);
    markup = markup.slice(0, match.index) + blank(match[0]) + markup.slice(match.index + match[0].length);
  }
  return [...scanCode(code, SYNTAX.php ?? {}), ...htmlComments(markup)].sort((a, b) => a.start - b.start);
}

export function findComments(source: string, language: string | null): Comment[] {
  if (language === 'markup') return scanMarkup(source);
  if (language === 'php') return scanPhp(source);
  const syntax = language && Object.hasOwn(SYNTAX, language) ? SYNTAX[language] : undefined;
  return syntax ? scanCode(source, syntax) : [];
}
