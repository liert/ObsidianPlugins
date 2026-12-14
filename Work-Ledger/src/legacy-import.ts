import { parseYaml, TFile, TFolder, type Vault } from "obsidian";
import { z } from "zod";
import { entryAnchor, monthPath } from "./ledger-markdown";
import { entriesSchema, entrySchema, maxEntries, plannedEntrySchema, type Capture, type PlannedEntry, type WorkEntry } from "./records";
import type { VaultLedger } from "./vault-ledger";

export const legacyRoot = "工作拾记";
const legacyInbox = `${legacyRoot}/原始输入`;
const legacyRecords = `${legacyRoot}/工作记录`;
const legacyReports = `${legacyRoot}/月报`;

const legacyCaptureFields = z.object({
  kind: z.literal("work-ledger-capture"), id: z.uuid(), createdAt: z.iso.datetime(), date: z.iso.date(),
  completed: z.boolean(), drafts: entriesSchema.optional(),
  plan: z.array(plannedEntrySchema).min(1).max(maxEntries).optional(),
});
const legacyEntryFields = z.object({
  kind: z.literal("work-ledger-entry"), id: z.uuid(), date: z.iso.date(), project: z.string(),
  captureId: z.uuid(), sourcePath: z.string(),
});

function readLegacyNote(text: string) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  return match ? { metadata: parseYaml(match[1] ?? ""), body: text.slice(match[0].length) } : null;
}

function filesUnder(vault: Vault, folderPath: string): TFile[] {
  const root = vault.getFolderByPath(folderPath);
  const files: TFile[] = [];
  if (!root) return files;
  const folders = [root];
  for (const folder of folders) {
    for (const child of folder.children) {
      if (child instanceof TFolder) folders.push(child);
      else if (child instanceof TFile && child.extension === "md") files.push(child);
    }
  }
  return files;
}

function legacySections(body: string) {
  const values = new Map<string, string>();
  const parts = body.split(/^## (工作内容|结果与影响|相关材料|原始输入)[ \t]*\r?$/mu);
  for (let index = 1; index < parts.length; index += 2) values.set(parts[index] ?? "", parts[index + 1]?.trim() ?? "");
  return { work: values.get("工作内容") ?? "", outcome: values.get("结果与影响") ?? "", evidence: values.get("相关材料") ?? "" };
}

export type LegacyLinkResolver = (reportPath: string, link: string) => string | undefined;
type LegacyLinkFormatter = (reportPath: string, targetPath: string, anchor: string, alias: string) => string;

function rewriteLinks(text: string, path: string, relocated: ReadonlyMap<string, WorkEntry>,
  resolve: LegacyLinkResolver, format: LegacyLinkFormatter): string {
  const links = /(?<![\\!])\[\[([^\]\r\n|#]+)(?:\|([^\]\r\n]+))?\]\]|(?<![\\!])\[([^\]\r\n]+)\]\(([^)\r\n]+)\)/gu;
  return text.replace(links, (match, wiki: string | undefined, wikiAlias: string | undefined,
    markdownAlias: string | undefined, markdown: string | undefined) => {
    let target: string;
    try { target = wiki ?? decodeURIComponent(markdown ?? ""); } catch { return match; }
    const oldPath = resolve(path, target);
    const entry = oldPath && relocated.get(oldPath);
    return entry ? format(path, entry.path, entryAnchor(entry.id), wikiAlias ?? markdownAlias ?? `工作记录 ${entry.date}`) : match;
  });
}

export async function importLegacy(vault: Vault, ledger: VaultLedger, resolve: LegacyLinkResolver, format: LegacyLinkFormatter) {
  const captures = new Map<string, { capture: Capture; completed: boolean }>();
  const relocated = new Map<string, WorkEntry>();
  const entryIds = new Set<string>();
  const pendingRecords = new Map<string, Map<string, PlannedEntry>>();
  let missingSources = 0;

  for (const file of filesUnder(vault, legacyInbox)) {
    const note = readLegacyNote(await vault.read(file));
    const parsed = legacyCaptureFields.safeParse(note?.metadata);
    if (!parsed.success) {
      if (note?.metadata?.kind === "work-ledger-capture") throw new Error(`旧版原文格式有误：${file.path}`);
      continue;
    }
    const { kind: _kind, completed, ...fields } = parsed.data;
    if (captures.has(fields.id)) throw new Error(`旧版原文 ID 重复：${fields.id}`);
    captures.set(fields.id, { capture: { ...fields, text: note?.body ?? "" }, completed });
  }

  for (const file of filesUnder(vault, legacyRecords)) {
    const note = readLegacyNote(await vault.read(file));
    const fields = legacyEntryFields.safeParse(note?.metadata);
    if (!fields.success) {
      if (note?.metadata?.kind === "work-ledger-entry") throw new Error(`旧版工作记录格式有误：${file.path}`);
      continue;
    }
    const { id, date, project, captureId } = fields.data;
    if (entryIds.has(id)) throw new Error(`旧版工作记录 ID 重复：${id}`);
    entryIds.add(id);
    const draft = entrySchema.parse({ date, project, ...legacySections(note?.body ?? "") });
    const original = captures.get(captureId);
    if (original?.capture.plan && !original.completed) {
      if (!original.capture.plan.some((item) => item.id === id)) throw new Error(`旧版记录未在确认批次中：${file.path}`);
      const batch = pendingRecords.get(captureId) ?? new Map<string, PlannedEntry>();
      batch.set(id, { ...draft, id });
      pendingRecords.set(captureId, batch);
      continue;
    }
    if (!original) missingSources += 1;
    relocated.set(file.path, { ...draft, id, captureId, path: monthPath(date.slice(0, 7)),
      sourcePath: monthPath((original?.capture.date ?? date).slice(0, 7)) });
  }

  const sources: Capture[] = [];
  const pending: Capture[] = [];
  for (const { capture, completed } of captures.values()) {
    if (completed) sources.push(capture);
    else pending.push({ ...capture, ...(capture.plan && {
      plan: capture.plan.map((entry) => pendingRecords.get(capture.id)?.get(entry.id) ?? entry),
    }) });
  }
  await ledger.archive(sources, [...relocated.values()]);
  await ledger.importPending(pending);

  let reports = 0;
  for (const file of filesUnder(vault, legacyReports)) {
    if (!/^\d{4}-\d{2} 月报-[\da-f]{8}\.md$/iu.test(file.path.split("/").at(-1) ?? "")) continue;
    const text = await vault.read(file);
    if (rewriteLinks(text, file.path, relocated, resolve, format) === text) continue;
    await vault.process(file, (current) => rewriteLinks(current, file.path, relocated, resolve, format));
    reports += 1;
  }
  return { entries: relocated.size, sources: sources.length, pending: pending.length, reports, missingSources };
}
