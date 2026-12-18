import { App, TAbstractFile, TFile, TFolder } from "obsidian";
import { candidatePaths, parseReference, vaultPath } from "./reference";

const PROTOCOL_HINT = /(?:evidence|callchain):/i;
const RAW_REFERENCE = /^((?:evidence|callchain):)([^#]*)(#.*)?$/i;

export interface DestinationRange {
  from: number;
  to: number;
  rawHref: string;
}

export function isEvidenceFilePath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".json");
}

export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Compute an explicit relative path (starting with ./ or ../) from a folder to a vault file path. */
export function relativeVaultPath(fromFolder: string, toPath: string): string {
  const fromParts = fromFolder ? fromFolder.split("/") : [];
  const toParts = toPath.split("/");
  let common = 0;
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = fromParts.length - common;
  const rest = toParts.slice(common).join("/");
  return ups === 0 ? `./${rest}` : `${"../".repeat(ups)}${rest}`;
}

/** Encode only characters that would break parseReference or Markdown destinations, keeping Unicode readable. */
export function encodeReferencePath(path: string, angleWrapped: boolean): string {
  let encoded = "";
  for (const ch of path) {
    const code = ch.charCodeAt(0);
    if (
      code <= 0x1f || code === 0x7f ||
      ch === "%" || ch === "#" || ch === "<" || ch === ">" ||
      (!angleWrapped && (/[\s()]/.test(ch)))
    ) {
      encoded += ch === "(" ? "%28" : ch === ")" ? "%29" : encodeURIComponent(ch);
    } else {
      encoded += ch;
    }
  }
  return encoded;
}

function findInlineCodeEnd(text: string, start: number, ticks: number): number {
  let pos = start + ticks;
  while (pos < text.length) {
    if (text[pos] === "`") {
      let run = 0;
      while (pos + run < text.length && text[pos + run] === "`") run++;
      if (run === ticks) return pos + run;
      pos += run;
    } else {
      pos++;
    }
  }
  return -1;
}

function skipFrontmatter(text: string): number {
  const open = /^---[ \t]*\r?\n/.exec(text);
  if (!open) return 0;
  let pos = open[0].length;
  while (pos < text.length) {
    const lineEnd = text.indexOf("\n", pos);
    const end = lineEnd < 0 ? text.length : lineEnd + 1;
    const line = text.slice(pos, end).replace(/\r?\n$/, "");
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) return end;
    pos = end;
  }
  return 0;
}

function lineBounds(text: string, pos: number): { content: string; next: number } {
  const newline = text.indexOf("\n", pos);
  const next = newline < 0 ? text.length : newline + 1;
  const content = text.slice(pos, next).replace(/\r?\n$/, "");
  return { content, next };
}

function parseBlockquotePrefix(line: string): { depth: number; rest: string } {
  let pos = 0;
  let depth = 0;
  while (pos < line.length) {
    const match = /^ {0,3}> ?/.exec(line.slice(pos));
    if (!match) break;
    depth++;
    pos += match[0].length;
  }
  return { depth, rest: line.slice(pos) };
}

function skipFencedCodeBlock(text: string, start: number): number {
  const { content, next } = lineBounds(text, start);
  const { depth, rest } = parseBlockquotePrefix(content);
  const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rest);
  if (!open) return -1;
  const fenceChar = open[1]![0]!;
  const fenceLen = open[1]!.length;
  if (fenceChar === "`" && open[2]!.includes("`")) return -1;

  let pos = next;
  while (pos < text.length) {
    const line = lineBounds(text, pos);
    const quote = parseBlockquotePrefix(line.content);
    if (depth > 0 && quote.depth < depth) return pos;
    const closePattern = fenceChar === "`"
      ? new RegExp(`^ {0,3}\`{${fenceLen},}[ \\t]*$`)
      : new RegExp(`^ {0,3}~{${fenceLen},}[ \\t]*$`);
    if (closePattern.test(quote.rest)) return line.next;
    pos = line.next;
  }
  return text.length;
}

function skipOptionalTitle(text: string, pos: number): number {
  let cursor = pos;
  while (cursor < text.length && (text[cursor] === " " || text[cursor] === "\t")) cursor++;
  if (cursor >= text.length) return cursor;
  const quote = text[cursor];
  if (quote !== "\"" && quote !== "'" && quote !== "(") return pos;
  const close = quote === "(" ? ")" : quote;
  cursor++;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === "\\" && cursor + 1 < text.length) { cursor += 2; continue; }
    if (ch === close) return cursor + 1;
    if (ch === "\n") {
      // Titles cannot contain blank lines.
      const nextLine = text.slice(cursor + 1);
      if (/^[ \t]*\r?\n/.test(nextLine)) return -1;
    }
    cursor++;
  }
  return -1;
}

function parseInlineDestination(text: string, openParen: number): { dest?: DestinationRange; end: number } | null {
  let pos = openParen + 1;
  let sawNewline = false;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === " " || ch === "\t") { pos++; continue; }
    if ((ch === "\r" || ch === "\n") && !sawNewline) {
      sawNewline = true;
      pos += ch === "\r" && text[pos + 1] === "\n" ? 2 : 1;
      continue;
    }
    break;
  }
  if (pos >= text.length) return null;

  const destStart = pos;
  let destEnd = -1;
  if (text[pos] === "<") {
    pos++;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\" && pos + 1 < text.length) { pos += 2; continue; }
      if (ch === ">") { destEnd = pos + 1; break; }
      if (ch === "\r" || ch === "\n" || ch === "<") return null;
      pos++;
    }
    if (destEnd < 0) return null;
  } else {
    let parens = 0;
    while (pos < text.length) {
      const ch = text[pos]!;
      const code = ch.charCodeAt(0);
      if (ch === "\\" && pos + 1 < text.length) { pos += 2; continue; }
      if (code <= 0x20 || code === 0x7f) break;
      if (ch === "(") { parens++; pos++; continue; }
      if (ch === ")") {
        if (parens === 0) break;
        parens--;
        pos++;
        continue;
      }
      pos++;
    }
    if (parens !== 0 || pos === destStart) return null;
    destEnd = pos;
  }

  let after = destEnd;
  let hasSpaceBeforeTitle = false;
  let titleNewline = false;
  while (after < text.length) {
    const ch = text[after];
    if (ch === " " || ch === "\t") { hasSpaceBeforeTitle = true; after++; continue; }
    if ((ch === "\r" || ch === "\n") && !titleNewline) {
      hasSpaceBeforeTitle = true;
      titleNewline = true;
      after += ch === "\r" && text[after + 1] === "\n" ? 2 : 1;
      continue;
    }
    break;
  }

  if (after < text.length && text[after] !== ")") {
    if (!hasSpaceBeforeTitle) return null;
    const afterTitle = skipOptionalTitle(text, after);
    if (afterTitle < 0 || afterTitle === after) return null;
    after = afterTitle;
    let endNewline = false;
    while (after < text.length) {
      const ch = text[after];
      if (ch === " " || ch === "\t") { after++; continue; }
      if ((ch === "\r" || ch === "\n") && !endNewline) {
        endNewline = true;
        after += ch === "\r" && text[after + 1] === "\n" ? 2 : 1;
        continue;
      }
      break;
    }
  }
  if (text[after] !== ")") return null;

  const rawHref = text.slice(destStart, destEnd);
  const inner = rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1) : rawHref;
  return {
    dest: RAW_REFERENCE.test(inner) ? { from: destStart, to: destEnd, rawHref } : undefined,
    end: after + 1
  };
}

function findLinkLabelEnd(text: string, openBracket: number): number {
  let pos = openBracket + 1;
  let depth = 1;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\\" && pos + 1 < text.length) { pos += 2; continue; }
    if (ch === "`") {
      let ticks = 0;
      while (pos + ticks < text.length && text[pos + ticks] === "`") ticks++;
      const end = findInlineCodeEnd(text, pos, ticks);
      pos = end < 0 ? pos + ticks : end;
      continue;
    }
    if (ch === "\n" && /^[ \t]*\r?\n/.test(text.slice(pos + 1))) return -1;
    if (ch === "[") { depth++; pos++; continue; }
    if (ch === "]") {
      depth--;
      if (depth === 0) return pos;
      pos++;
      continue;
    }
    pos++;
  }
  return -1;
}

function parseReferenceDefinition(text: string, lineStart: number): { dest?: DestinationRange; end: number } | null {
  const { content, next } = lineBounds(text, lineStart);
  const { rest } = parseBlockquotePrefix(content);
  const offsetInLine = content.length - rest.length;
  const leading = /^ {0,3}\[/.exec(rest);
  if (!leading) return null;

  const openBracket = lineStart + offsetInLine + leading[0].length - 1;
  let pos = openBracket + 1;
  let hasContent = false;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\\" && pos + 1 < text.length) { hasContent = true; pos += 2; continue; }
    if (ch === "[") return null;
    if (ch === "]") break;
    if (ch === "\n" && /^[ \t]*\r?\n/.test(text.slice(pos + 1))) return null;
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") hasContent = true;
    pos++;
  }
  if (!hasContent || text[pos] !== "]" || text[pos + 1] !== ":") return null;
  pos += 2;

  let sawNewline = false;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === " " || ch === "\t") { pos++; continue; }
    if ((ch === "\r" || ch === "\n") && !sawNewline) {
      sawNewline = true;
      pos += ch === "\r" && text[pos + 1] === "\n" ? 2 : 1;
      continue;
    }
    break;
  }
  if (pos >= text.length) return null;

  const destStart = pos;
  let destEnd = -1;
  if (text[pos] === "<") {
    pos++;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\" && pos + 1 < text.length) { pos += 2; continue; }
      if (ch === ">") { destEnd = pos + 1; break; }
      if (ch === "\r" || ch === "\n" || ch === "<") return null;
      pos++;
    }
    if (destEnd < 0) return null;
  } else {
    while (pos < text.length) {
      const code = text.charCodeAt(pos);
      if (code <= 0x20 || code === 0x7f) break;
      pos++;
    }
    if (pos === destStart) return null;
    destEnd = pos;
  }

  // Destination must end at whitespace or end-of-line (with optional title before EOL).
  let after = destEnd;
  while (after < text.length && (text[after] === " " || text[after] === "\t")) after++;
  if (after < text.length && text[after] !== "\r" && text[after] !== "\n") {
    if (after === destEnd) return null;
    const afterTitle = skipOptionalTitle(text, after);
    if (afterTitle < 0 || afterTitle === after) return null;
    after = afterTitle;
    while (after < text.length && (text[after] === " " || text[after] === "\t")) after++;
    if (after < text.length && text[after] !== "\r" && text[after] !== "\n") return null;
  }

  const end = after < text.length ? lineBounds(text, after).next : Math.max(next, after);
  const rawHref = text.slice(destStart, destEnd);
  const inner = rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1) : rawHref;
  if (!RAW_REFERENCE.test(inner)) return null;
  return { dest: { from: destStart, to: destEnd, rawHref }, end };
}

/** Find all evidence/callchain link destinations in Markdown, ignoring frontmatter, code, and HTML comments. */
export function findMarkdownDestinations(text: string): DestinationRange[] {
  if (!PROTOCOL_HINT.test(text)) return [];
  const results: DestinationRange[] = [];
  let pos = skipFrontmatter(text);

  while (pos < text.length) {
    const atLineStart = pos === 0 || text[pos - 1] === "\n";
    if (atLineStart) {
      const afterFence = skipFencedCodeBlock(text, pos);
      if (afterFence >= 0) {
        pos = afterFence;
        continue;
      }
      const refDef = parseReferenceDefinition(text, pos);
      if (refDef) {
        if (refDef.dest) results.push(refDef.dest);
        pos = refDef.end;
        continue;
      }
    }

    const ch = text[pos];
    if (ch === "\\" && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (ch === "<" && text.startsWith("<!--", pos)) {
      const close = text.indexOf("-->", pos + 4);
      pos = close < 0 ? text.length : close + 3;
      continue;
    }
    if (ch === "`") {
      let ticks = 0;
      while (pos + ticks < text.length && text[pos + ticks] === "`") ticks++;
      const end = findInlineCodeEnd(text, pos, ticks);
      pos = end < 0 ? pos + ticks : end;
      continue;
    }
    if (ch === "!" && text[pos + 1] === "[") {
      const closeBracket = findLinkLabelEnd(text, pos + 1);
      if (closeBracket >= 0 && text[closeBracket + 1] === "(") {
        const parsed = parseInlineDestination(text, closeBracket + 1);
        if (parsed) {
          pos = parsed.end;
          continue;
        }
      }
      pos += 2;
      continue;
    }
    if (ch === "[") {
      const closeBracket = findLinkLabelEnd(text, pos);
      if (closeBracket > pos + 1 && text[closeBracket + 1] === "(") {
        const parsed = parseInlineDestination(text, closeBracket + 1);
        if (parsed) {
          if (parsed.dest) results.push(parsed.dest);
          pos = parsed.end;
          continue;
        }
      }
    }
    pos++;
  }
  return results;
}

export interface RenameResolutionContext {
  oldSourcePath: string;
  newSourcePath: string;
  renames: ReadonlyMap<string, string>;
  newToOld: ReadonlyMap<string, string>;
  oldDefaultDatabase: string;
  newDefaultDatabase: string;
  fileExistsNow: (path: string) => boolean;
}

export function resolveUpdatedHref(rawHref: string, context: RenameResolutionContext): string {
  const angleWrapped = rawHref.startsWith("<") && rawHref.endsWith(">");
  const inner = angleWrapped ? rawHref.slice(1, -1) : rawHref;
  const parts = RAW_REFERENCE.exec(inner);
  if (!parts) return rawHref;

  const prefix = parts[1]!;
  const rawPath = parts[2] ?? "";
  const rawFragment = parts[3] ?? "";
  if (!rawPath) return rawHref;

  let reference;
  try {
    reference = parseReference(inner);
  } catch {
    return rawHref;
  }
  if (!reference || !reference.path) return rawHref;

  let oldCandidates: string[];
  try {
    oldCandidates = candidatePaths(reference.path, context.oldSourcePath, context.oldDefaultDatabase);
  } catch {
    return rawHref;
  }

  let matchedIndex = -1;
  let oldTarget: string | null = null;
  let newTarget: string | null = null;
  for (let index = 0; index < oldCandidates.length; index++) {
    const candidate = oldCandidates[index]!;
    const renamed = context.renames.get(candidate);
    if (renamed !== undefined) {
      matchedIndex = index;
      oldTarget = candidate;
      newTarget = renamed;
      break;
    }
    if (!context.newToOld.has(candidate) && context.fileExistsNow(candidate)) {
      matchedIndex = index;
      oldTarget = candidate;
      newTarget = candidate;
      break;
    }
  }
  if (!oldTarget || !newTarget) return rawHref;
  if (!isEvidenceFilePath(oldTarget) || !isEvidenceFilePath(newTarget)) return rawHref;

  try {
    const newCandidates = candidatePaths(reference.path, context.newSourcePath, context.newDefaultDatabase);
    const currentResolved = newCandidates.find(path => context.fileExistsNow(path));
    if (currentResolved === newTarget) return rawHref;
  } catch {
    // Path is no longer valid from the new source folder; recompute below.
  }

  const newSourceFolder = folderOf(context.newSourcePath);
  let nextPath: string;
  if (reference.path.startsWith("/")) {
    nextPath = `/${newTarget}`;
  } else if (/^\.{1,2}\//.test(reference.path)) {
    nextPath = relativeVaultPath(newSourceFolder, newTarget);
  } else if (newSourceFolder && matchedIndex === 0 && newTarget.startsWith(`${newSourceFolder}/`)) {
    nextPath = newTarget.slice(newSourceFolder.length + 1);
  } else {
    const shadowedLocal = newSourceFolder ? vaultPath(`${newSourceFolder}/${newTarget}`) : newTarget;
    nextPath = shadowedLocal !== newTarget && context.fileExistsNow(shadowedLocal) ? `/${newTarget}` : newTarget;
  }

  const encodedPath = encodeReferencePath(nextPath, angleWrapped);
  const updatedInner = `${prefix}${encodedPath}${rawFragment}`;
  return angleWrapped ? `<${updatedInner}>` : updatedInner;
}

export function rewriteMarkdownReferences(text: string, context: RenameResolutionContext): string {
  const destinations = findMarkdownDestinations(text);
  if (!destinations.length) return text;
  let changed = false;
  let cursor = 0;
  let output = "";
  for (const dest of destinations) {
    const updated = resolveUpdatedHref(dest.rawHref, context);
    if (updated !== dest.rawHref) {
      changed = true;
      output += text.slice(cursor, dest.from) + updated;
      cursor = dest.to;
    }
  }
  return changed ? output + text.slice(cursor) : text;
}

export function rewriteJsonReferences(jsonText: string, context: RenameResolutionContext): string {
  if (!PROTOCOL_HINT.test(jsonText)) return jsonText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return jsonText;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return jsonText;
  const database = parsed as Record<string, unknown>;
  if (database.version !== 1 || !database.records || typeof database.records !== "object" || Array.isArray(database.records)) {
    return jsonText;
  }

  let changed = false;
  for (const entry of Object.values(database.records as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (!Array.isArray(record.evidence)) continue;
    for (const item of record.evidence) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const section = item as Record<string, unknown>;
      if (section.kind !== "markdown" || typeof section.content !== "string") continue;
      const updated = rewriteMarkdownReferences(section.content, context);
      if (updated !== section.content) {
        section.content = updated;
        changed = true;
      }
    }
  }
  if (!changed) return jsonText;

  const indent = jsonText.match(/(?:^|\n)([\t ]+)"/)?.[1] ?? (jsonText.includes("\n") ? "  " : undefined);
  const newline = jsonText.includes("\r\n") ? "\r\n" : "\n";
  return JSON.stringify(database, null, indent).replace(/\n/g, newline) + (jsonText.endsWith("\n") ? newline : "");
}

function collectFolderRenames(folder: TFolder, oldFolderPath: string, add: (oldPath: string, newPath: string) => void): void {
  const prefix = `${folder.path}/`;
  const stack: TAbstractFile[] = [...folder.children];
  while (stack.length) {
    const child = stack.pop()!;
    if (child instanceof TFolder) {
      stack.push(...child.children);
    } else if (child instanceof TFile && child.path.startsWith(prefix)) {
      const oldChildPath = `${oldFolderPath}${child.path.slice(folder.path.length)}`;
      add(oldChildPath, child.path);
    }
  }
}

export class EvidenceLinkUpdater {
  private pending = new Map<string, string>();
  private scheduled = false;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private app: App,
    private getDefaultDatabase: () => string,
    private setDefaultDatabase: (nextPath: string) => Promise<void>
  ) {}

  handleRename(file: TAbstractFile, oldPath: string): void {
    if (this.disposed || !oldPath || oldPath === file.path) return;
    const record = (from: string, to: string): void => {
      if (!from || from === to) return;
      // Compose chained renames within the same batch (A -> B, B -> C => A -> C).
      for (const [existingOld, existingNew] of this.pending) {
        if (existingNew === from) {
          if (existingOld === to) this.pending.delete(existingOld);
          else this.pending.set(existingOld, to);
          return;
        }
      }
      this.pending.set(from, to);
    };

    if (file instanceof TFile) {
      record(oldPath, file.path);
    } else if (file instanceof TFolder) {
      collectFolderRenames(file, oldPath, record);
    } else {
      return;
    }

    if (!this.pending.size || this.scheduled) return;
    this.scheduled = true;
    this.queue = this.queue.then(() => Promise.resolve()).then(() => this.drain());
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  dispose(): void {
    this.disposed = true;
    this.pending.clear();
  }

  private async drain(): Promise<void> {
    this.scheduled = false;
    if (this.disposed || !this.pending.size) return;
    const batch = new Map(this.pending);
    this.pending.clear();
    await this.applyBatch(batch);
  }

  private async applyBatch(renames: Map<string, string>): Promise<void> {
    const relevant = new Map<string, string>();
    for (const [oldPath, newPath] of renames) {
      if (isEvidenceFilePath(oldPath) || isEvidenceFilePath(newPath)) relevant.set(oldPath, newPath);
    }
    if (!relevant.size) return;

    const newToOld = new Map<string, string>();
    for (const [oldPath, newPath] of relevant) newToOld.set(newPath, oldPath);

    let oldDefaultDatabase = "";
    try {
      oldDefaultDatabase = vaultPath(this.getDefaultDatabase());
    } catch {
      oldDefaultDatabase = "";
    }
    let newDefaultDatabase = oldDefaultDatabase;
    const renamedDefault = oldDefaultDatabase ? relevant.get(oldDefaultDatabase) : undefined;
    if (renamedDefault && renamedDefault.toLowerCase().endsWith(".json")) {
      newDefaultDatabase = renamedDefault;
      try {
        await this.setDefaultDatabase(renamedDefault);
      } catch {
        // Keep updating explicit references even if saving settings fails.
      }
    }

    const fileExistsNow = (path: string): boolean => this.app.vault.getAbstractFileByPath(path) instanceof TFile;
    const candidates = this.app.vault.getFiles().filter(file => isEvidenceFilePath(file.path));

    for (const file of candidates) {
      if (this.disposed) return;
      const newSourcePath = file.path;
      const oldSourcePath = newToOld.get(newSourcePath) ?? newSourcePath;
      const context: RenameResolutionContext = {
        oldSourcePath,
        newSourcePath,
        renames: relevant,
        newToOld,
        oldDefaultDatabase,
        newDefaultDatabase,
        fileExistsNow
      };
      const isJson = file.extension.toLowerCase() === "json";
      const rewrite = (content: string): string => isJson
        ? rewriteJsonReferences(content, context)
        : rewriteMarkdownReferences(content, context);

      try {
        const snapshot = await this.app.vault.cachedRead(file);
        if (!PROTOCOL_HINT.test(snapshot)) continue;
        if (rewrite(snapshot) === snapshot) continue;
        await this.app.vault.process(file, current => rewrite(current));
      } catch {
        // Skip unreadable or concurrently removed files without interrupting other updates.
      }
    }
  }
}
