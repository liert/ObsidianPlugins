import { z } from "zod";
import { entriesSchema, entrySchema, maxEntries, monthSchema, plannedEntrySchema, sameEntry, type Capture, type OriginalInput, type ParseIssue, type WorkEntry } from "./records";

export const ledgerRoot = "Work Ledger";
export const recordsRoot = `${ledgerRoot}/Records`;
export const inboxPath = `${ledgerRoot}/Inbox.md`;
export const reportsRoot = `${ledgerRoot}/Reports`;

export function monthPath(month: string): string {
  return `${recordsRoot}/${monthSchema.parse(month)}.md`;
}

export function monthAtPath(path: string): string | undefined {
  if (!path.startsWith(`${recordsRoot}/`) || !path.endsWith(".md")) return;
  const month = monthSchema.safeParse(path.slice(recordsRoot.length + 1, -3));
  if (month.success) return month.data;
}

export function entryAnchor(id: string): string { return `#^wl-entry-${id}`; }
export function sourceAnchor(id: string): string { return `#^wl-source-${id}`; }

const sourceFields = z.object({ id: z.uuid(), date: z.iso.date(), createdAt: z.iso.datetime() });
const captureFields = sourceFields.extend({
  drafts: entriesSchema.optional(),
  plan: z.array(plannedEntrySchema).min(1).max(maxEntries).optional(),
}).refine((fields) => !(fields.drafts && fields.plan));
const entryFields = z.object({
  id: z.uuid(), date: z.iso.date(), project: z.string(), captureId: z.uuid(), sourceMonth: monthSchema,
});
const deletedFields = z.object({ id: z.uuid() });

type Kind = "entry" | "source" | "draft" | "deleted" | "deleted-source";
type Block = { kind: Kind; metadata: unknown; body: string; start: number; end: number; line: number; id?: string };
type OpenBlock = Pick<Block, "start" | "line" | "id"> & { bodyStart: number; header: string };

function blockIssue(path: string, block: { line: number; id?: string }, message: string): ParseIssue {
  return { path, line: block.line, id: block.id, message };
}

function issueMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    const field = error.issues[0]?.path.join(".");
    return field ? `字段 ${field} 的值无效。` : "区块字段格式无效。";
  }
  return error instanceof Error ? error.message : "区块格式无效。";
}

function scanBlocks(text: string, path: string): { blocks: Block[]; issues: ParseIssue[] } {
  const tokens = /^<!-- work-ledger:([^\r\n]*)\r?$|^<!-- \/work-ledger[^\r\n]*\r?$/gmu;
  const blocks: Block[] = [];
  const issues: ParseIssue[] = [];
  let open: OpenBlock | undefined;
  let line = 1;
  let nextBreak = text.indexOf("\n");
  for (const token of text.matchAll(tokens)) {
    const position = token.index;
    while (nextBreak !== -1 && nextBreak < position) {
      line += 1;
      nextBreak = text.indexOf("\n", nextBreak + 1);
    }
    const header = token[1];
    if (header !== undefined) {
      if (open) issues.push(blockIssue(path, open, "缺少区块结束标记。"));
      open = { start: position, bodyStart: position + token[0].length + 1, line, header,
        id: /"id"\s*:\s*"([\da-f-]{36})"/iu.exec(header)?.[1] };
      continue;
    }

    if (!open) {
      issues.push(blockIssue(path, { line }, "没有对应起始标记的区块结束标记。"));
      continue;
    }
    const previous = open;
    open = undefined;
    if (!/^<!-- \/work-ledger -->[ \t]*\r?$/u.test(token[0])) {
      issues.push(blockIssue(path, previous, "区块结束标记格式无效。"));
      continue;
    }
    const fields = /^(entry|source|draft|deleted|deleted-source) (\{.*\}) -->[ \t]*$/u.exec(previous.header);
    if (!fields?.[2]) {
      issues.push(blockIssue(path, previous, "区块起始标记格式无效。"));
      continue;
    }
    try {
      const metadata: unknown = JSON.parse(fields[2]);
      const id = metadata && typeof metadata === "object" && "id" in metadata && typeof metadata.id === "string"
        ? metadata.id : previous.id;
      const end = position + token[0].length - (token[0].endsWith("\r") ? 1 : 0);
      blocks.push({ kind: fields[1] as Kind, metadata, body: text.slice(previous.bodyStart, position), end,
        start: previous.start, line: previous.line, id });
    } catch {
      issues.push(blockIssue(path, previous, "区块标记中的 JSON 无效。"));
    }
  }
  if (open) issues.push(blockIssue(path, open, "缺少区块结束标记。"));
  return { blocks, issues };
}

function decodeQuote(block: Block, anchor?: string): string[] {
  const lines = block.body.replace(/\r\n/gu, "\n").replace(/\n$/u, "").split("\n");
  if (anchor) while (lines.at(-1) === "") lines.pop();
  if (anchor && (lines.pop() !== anchor.slice(1) || lines.pop() !== "")) {
    throw new Error("区块缺少正确的链接锚点。");
  }
  return lines.map((line) => {
    if (line === ">") return "";
    if (!line.startsWith("> ")) throw new Error("区块正文每行需要以 > 开头。");
    return line.slice(2);
  });
}

function readEntryFields(lines: string[]) {
  const values = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines) {
    const label = /^(工作内容|结果与影响|相关材料|原文)[：:](.*)$/u.exec(line);
    if (label?.[1] !== undefined) {
      if (values.has(label[1])) throw new Error(`字段「${label[1]}」重复。`);
      current = [label[2] ?? ""];
      values.set(label[1], current);
    } else if (current) {
      current.push(line.startsWith("  ") ? line.slice(2) : line);
    } else if (line.trim()) {
      throw new Error("记录正文需要从字段标签开始。");
    }
  }
  if (!values.get("工作内容")?.join("\n").trim()) throw new Error("缺少字段「工作内容」。");
  return {
    work: values.get("工作内容")?.join("\n") ?? "",
    outcome: values.get("结果与影响")?.join("\n") ?? "",
    evidence: values.get("相关材料")?.join("\n") ?? "",
  };
}

function parseMonth(text: string, month: string) {
  const path = monthPath(month);
  const entries = new Map<string, { entry: WorkEntry; block: Block }>();
  const sources = new Map<string, { source: OriginalInput; block: Block }>();
  const deletedIds = new Set<string>();
  const deletedSourceIds = new Set<string>();
  const { blocks, issues } = scanBlocks(text, path);
  for (const block of blocks) {
    try {
      if (block.kind === "source") {
        const fields = sourceFields.parse(block.metadata);
        if (!fields.date.startsWith(`${month}-`)) throw new Error("原文日期与文件月份不一致。");
        if (sources.has(fields.id) || deletedSourceIds.has(fields.id)) throw new Error("原文 ID 重复。");
        sources.set(fields.id, { source: { ...fields, text: decodeQuote(block, sourceAnchor(fields.id)).join("\n") }, block });
        continue;
      }
      if (block.kind === "deleted" || block.kind === "deleted-source") {
        const { id } = deletedFields.parse(block.metadata);
        const [deleted, current] = block.kind === "deleted" ? [deletedIds, entries] : [deletedSourceIds, sources];
        if (deleted.has(id) || current.has(id) || block.body.trim()) throw new Error("删除标记无效或 ID 重复。");
        deleted.add(id);
        continue;
      }
      if (block.kind !== "entry") throw new Error("月度文件中包含不支持的区块。");
      const fields = entryFields.parse(block.metadata);
      if (!fields.date.startsWith(`${month}-`)) throw new Error("记录日期与文件月份不一致。");
      if (entries.has(fields.id) || deletedIds.has(fields.id)) throw new Error("工作记录 ID 重复。");
      const fieldsFromBody = readEntryFields(decodeQuote(block, entryAnchor(fields.id)));
      const entry = entrySchema.parse({ date: fields.date, project: fields.project, ...fieldsFromBody });
      entries.set(fields.id, {
        entry: { ...entry, id: fields.id, captureId: fields.captureId, path, sourcePath: monthPath(fields.sourceMonth) }, block,
      });
    } catch (error) {
      issues.push(blockIssue(path, block, issueMessage(error)));
    }
  }
  return { entries, sources, deletedIds, deletedSourceIds, issues: issues.sort((a, b) => a.line - b.line) };
}

export function readMonth(text: string, month: string) {
  const { entries, sources, deletedIds, deletedSourceIds, issues } = parseMonth(text, month);
  return {
    entries: [...entries.values()].map(({ entry }) => entry),
    sources: new Map([...sources].map(([id, { source }]) => [id, source])),
    deletedIds, deletedSourceIds, issues,
  };
}

function markDeleted(text: string, { start, end }: Block, kind: "deleted" | "deleted-source", id: string): string {
  const newline = text.startsWith("\r\n", end) ? "\r\n" : "\n";
  const marker = `<!-- work-ledger:${kind} ${JSON.stringify({ id })} -->${newline}<!-- /work-ledger -->`;
  return text.slice(0, start) + marker + text.slice(end);
}

export function deleteMonthEntry(text: string, month: string, expected: WorkEntry): string {
  const { entries, deletedIds, issues } = parseMonth(text, month);
  if (issues.some(({ id }) => id === expected.id)) throw new Error("这条记录的区块有格式问题，请先修复后再删除。");
  if (deletedIds.has(expected.id)) return text;
  const target = entries.get(expected.id);
  if (!target) throw new Error("这条记录已移动或删除，请刷新日历。");
  if (!sameEntry(target.entry, expected)) throw new Error("这条记录已更新，请刷新日历后重新确认。");

  return markDeleted(text, target.block, "deleted", expected.id);
}

export function deleteUnusedMonthSource(text: string, month: string, captureId: string): string {
  const { entries, sources, issues } = parseMonth(text, month);
  if (issues.length) return text;
  const target = sources.get(captureId);
  if (!target) return text;
  for (const { entry } of entries.values()) {
    if (entry.captureId === captureId && entry.sourcePath === monthPath(month)) return text;
  }
  return markDeleted(text, target.block, "deleted-source", captureId);
}

export function readInbox(text: string) {
  const drafts = new Map<string, { capture: Capture; block: Block }>();
  const { blocks, issues } = scanBlocks(text, inboxPath);
  for (const block of blocks) {
    try {
      if (block.kind !== "draft") throw new Error("收件箱中包含不支持的区块。");
      const fields = captureFields.parse(block.metadata);
      if (drafts.has(fields.id)) throw new Error("草稿 ID 重复。");
      const capture = { ...fields, text: decodeQuote(block).join("\n") };
      drafts.set(fields.id, { capture, block });
    } catch (error) {
      issues.push(blockIssue(inboxPath, block, issueMessage(error)));
    }
  }
  return { drafts, issues: issues.sort((a, b) => a.line - b.line) };
}

function formatBlock(kind: Kind, fields: object, text: string, anchor?: string): string {
  const quoted = text.replace(/\r\n?/gu, "\n").split("\n").map((line) => `> ${line}`).join("\n");
  const header = JSON.stringify(fields).replace(/-->/gu, "--\\u003e");
  return `<!-- work-ledger:${kind} ${header} -->\n${quoted}${anchor ? `\n\n${anchor.slice(1)}\n` : ""}\n<!-- /work-ledger -->`;
}

export function formatDraft({ text, ...fields }: Capture): string { return formatBlock("draft", fields, text); }
export function formatSource({ id, date, createdAt, text }: OriginalInput): string {
  return formatBlock("source", { id, date, createdAt }, text, sourceAnchor(id));
}

export function formatEntry(entry: WorkEntry): string {
  const { id, date, project, captureId } = entry;
  const sourceMonth = monthAtPath(entry.sourcePath);
  if (!sourceMonth) throw new Error("无法确定原文所属月份。");
  const field = (label: string, value: string) => `${label}：${value.replace(/\n/gu, "\n  ")}`;
  return formatBlock("entry", { id, date, project, captureId, sourceMonth }, [
    field("工作内容", entry.work), field("结果与影响", entry.outcome), field("相关材料", entry.evidence),
    `原文：[[${entry.sourcePath.slice(0, -3)}${sourceAnchor(entry.captureId)}|查看原文]]`,
  ].join("\n"), entryAnchor(id));
}

export function appendBlocks(text: string, additions: string[]): string {
  const separator = text.endsWith("\n") ? "\n" : "\n\n";
  return additions.length ? `${text}${separator}${additions.join("\n\n")}\n` : text;
}
