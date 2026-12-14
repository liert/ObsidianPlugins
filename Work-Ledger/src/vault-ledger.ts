import type { TFile, Vault } from "obsidian";
import { z } from "zod";
import {
  appendBlocks, deleteMonthEntry, deleteUnusedMonthSource, formatDraft, formatEntry, formatSource, inboxPath, ledgerRoot,
  monthAtPath, monthPath, readInbox, readMonth, recordsRoot, reportsRoot, sourceAnchor,
} from "./ledger-markdown";
import {
  compareEntries, entriesSchema, maxCaptureLength, monthSchema, sameEntry, type Capture, type EntryDraft, type InboxRead,
  type MonthRead, type OriginalInput, type WorkEntry,
} from "./records";

const inboxTitle = "# Work Ledger Inbox\n";

function sameOriginal(first: OriginalInput, second: OriginalInput): boolean {
  return first.id === second.id && first.date === second.date && first.createdAt === second.createdAt &&
    first.text.replace(/\r\n?/gu, "\n") === second.text.replace(/\r\n?/gu, "\n");
}

export class VaultLedger {
  private inboxCache?: { text: string; parsed: ReturnType<typeof readInbox> };
  private lastMonth?: { month: string; text: string; parsed: ReturnType<typeof readMonth> };
  private readonly confirming = new Set<string>();
  private readonly changingSources = new Set<string>();

  constructor(private readonly vault: Vault) {}

  async addCapture(text: string, date: string): Promise<Capture> {
    const original = z.string().max(maxCaptureLength).refine((value) => value.trim().length > 0).parse(text);
    const capture = { id: crypto.randomUUID(), text: original, date: z.iso.date().parse(date), createdAt: new Date().toISOString() };
    await this.updateNote(inboxPath, inboxTitle, (content) => appendBlocks(content, [formatDraft(capture)]));
    return capture;
  }

  async pendingCaptures(): Promise<InboxRead> {
    const text = await this.readNote(inboxPath);
    if (!this.inboxCache || this.inboxCache.text !== text) this.inboxCache = { text, parsed: readInbox(text) };
    const { drafts, issues } = this.inboxCache.parsed;
    const captures = [...drafts.values()].map(({ capture }) => capture)
      .sort((first, second) => second.createdAt.localeCompare(first.createdAt));
    return { captures, issues };
  }

  async confirm(capture: Capture, drafts: EntryDraft[]): Promise<WorkEntry[]> {
    if (this.confirming.has(capture.id) || this.changingSources.has(capture.id)) {
      throw new Error("这份原文正在处理，请稍后重试。");
    }
    this.confirming.add(capture.id);
    try {
      const prepared = await this.updateNote(inboxPath, inboxTitle, (content) => {
        const { drafts: inbox, issues } = readInbox(content);
        if (issues.some(({ id }) => id === capture.id)) throw new Error("这条草稿有格式问题，请修复后再确认。");
        const current = inbox.get(capture.id);
        if (!current) throw new Error("这条草稿已处理或移动，请刷新收件箱。");
        if (!sameOriginal(current.capture, capture)) throw new Error("原文已变更，请刷新收件箱后重新核对。");
        if (current.capture.plan) return content;
        if (JSON.stringify(current.capture.drafts) !== JSON.stringify(capture.drafts)) {
          throw new Error("草稿已变更，请刷新收件箱后重新核对。");
        }
        const { drafts: _drafts, ...fields } = current.capture;
        const plan = entriesSchema.parse(drafts).map((draft) => ({ ...draft, id: crypto.randomUUID() }));
        return content.slice(0, current.block.start) + formatDraft({ ...fields, plan }) + content.slice(current.block.end);
      });
      const current = readInbox(prepared).drafts.get(capture.id)?.capture;
      if (!current?.plan) throw new Error("未能保存待确认的记录。");

      const entries = current.plan.map((draft): WorkEntry => ({
        ...draft, captureId: current.id, path: monthPath(draft.date.slice(0, 7)), sourcePath: monthPath(current.date.slice(0, 7)),
      }));
      await this.archive([current], entries);
      await this.updateNote(inboxPath, inboxTitle, (content) => {
        const { drafts: inbox, issues } = readInbox(content);
        if (issues.some(({ id }) => id === capture.id)) throw new Error("归档期间草稿出现格式问题，请先核对已写入的记录。");
        const saved = inbox.get(capture.id);
        if (!saved) return content;
        if (!sameOriginal(saved.capture, current) || JSON.stringify(saved.capture.plan) !== JSON.stringify(current.plan)) {
          throw new Error("归档期间草稿发生了变更，请先核对已写入的记录。");
        }
        const before = content.slice(0, saved.block.start).replace(/(?:\r?\n[ \t]*)+$/u, "");
        const after = content.slice(saved.block.end).replace(/^\r?\n(?:[ \t]*\r?\n)*/u, "");
        return before ? `${before}${after ? `\n\n${after}` : "\n"}` : after || inboxTitle;
      });
      return entries;
    } finally {
      this.confirming.delete(capture.id);
    }
  }

  async entriesForMonth(month: string): Promise<MonthRead> {
    const { entries, issues } = await this.month(month);
    if (!entries.length) return { entries, issues };
    const inbox = await this.pendingCaptures();
    const uncommitted = new Set(inbox.captures.filter((capture) => capture.plan).map((capture) => capture.id));
    for (const { id } of inbox.issues) if (id) uncommitted.add(id);
    return { entries: entries.filter((entry) => !uncommitted.has(entry.captureId)).sort(compareEntries),
      issues: [...issues, ...inbox.issues] };
  }

  async deleteEntry(entry: WorkEntry): Promise<void> {
    const month = monthAtPath(entry.path);
    const file = month ? this.vault.getFileByPath(entry.path) : null;
    if (!month || !file) throw new Error("这条记录所在的月度文件已移动或删除，请刷新日历。");
    if (this.confirming.has(entry.captureId)) throw new Error("这份原文正在归档，请稍后重试。");
    await this.changeSources(new Set([entry.captureId]), async () => {
      const sourceMonth = monthAtPath(entry.sourcePath);
      const sourceFile = sourceMonth ? this.vault.getFileByPath(entry.sourcePath) : null;
      const removeOriginal = sourceFile && !(await this.hasOtherSourceReferences(entry));
      await this.vault.process(file, (content) => {
        const updated = deleteMonthEntry(content, month, entry);
        return removeOriginal && entry.sourcePath === entry.path
          ? deleteUnusedMonthSource(updated, month, entry.captureId)
          : updated;
      });
      if (removeOriginal && sourceFile && sourceMonth && entry.sourcePath !== entry.path) {
        try {
          await this.vault.process(sourceFile, (content) => deleteUnusedMonthSource(content, sourceMonth, entry.captureId));
        } catch (error) {
          throw new Error("工作记录已删除，跨月原文清理失败。可以重试清理。", { cause: error });
        }
      }
    });
  }

  async sourceFor(entry: WorkEntry): Promise<string> {
    const month = monthAtPath(entry.sourcePath);
    if (!month || !(await this.month(month)).sources.has(entry.captureId)) throw new Error("找不到这条记录的原文。");
    return `${entry.sourcePath}${sourceAnchor(entry.captureId)}`;
  }

  async saveReport(month: string, render: (path: string) => string): Promise<TFile> {
    const period = monthSchema.parse(month);
    await this.ensureFolder(reportsRoot);
    const path = `${reportsRoot}/${period} 月报-${crypto.randomUUID().slice(0, 8)}.md`;
    return this.vault.create(path, render(path));
  }

  async archive(sources: OriginalInput[], entries: WorkEntry[]): Promise<void> {
    const ids = new Set([...sources.map(({ id }) => id), ...entries.map(({ captureId }) => captureId)]);
    await this.changeSources(ids, () => this.archiveMonths(sources, entries));
  }

  private async archiveMonths(sources: OriginalInput[], entries: WorkEntry[]): Promise<void> {
    const batches = new Map<string, { sources: OriginalInput[]; entries: WorkEntry[] }>();
    function batch(month: string) {
      const existing = batches.get(month) ?? { sources: [], entries: [] };
      batches.set(month, existing);
      return existing;
    }
    for (const source of sources) batch(source.date.slice(0, 7)).sources.push(source);
    for (const entry of entries) batch(entry.date.slice(0, 7)).entries.push(entry);
    for (const [month, data] of batches) {
      const path = monthPath(month);
      await this.updateNote(path, `# ${month}\n`, (content) => {
        const parsed = readMonth(content, month);
        const byId = new Map(parsed.entries.map((entry) => [entry.id, entry]));
        const invalidIds = new Set(parsed.issues.map(({ id }) => id));
        const newSources = new Set<string>();
        const newEntries = new Set<string>();
        const additions: string[] = [];
        for (const source of data.sources) {
          if (parsed.deletedSourceIds.has(source.id)) continue;
          if (invalidIds.has(source.id)) throw new Error(`${path} 中原文 ${source.id} 需要先修复。`);
          const current = parsed.sources.get(source.id);
          if (current && !sameOriginal(current, source)) throw new Error(`${path} 的原文 ID 冲突：${source.id}`);
          if (!current) {
            additions.push(formatSource(source));
            newSources.add(source.id);
            parsed.sources.set(source.id, source);
          }
        }
        for (const entry of data.entries) {
          if (parsed.deletedIds.has(entry.id)) continue;
          if (invalidIds.has(entry.id)) throw new Error(`${path} 中工作记录 ${entry.id} 需要先修复。`);
          const current = byId.get(entry.id);
          if (current && !sameEntry(current, entry)) throw new Error(`${path} 的工作记录 ID 冲突：${entry.id}`);
          if (!current) {
            additions.push(formatEntry(entry));
            newEntries.add(entry.id);
            byId.set(entry.id, entry);
          }
        }
        const updated = appendBlocks(content, additions);
        if (additions.length) {
          const checked = readMonth(updated, month);
          const checkedEntries = new Set(checked.entries.map(({ id }) => id));
          if ([...newSources].some((id) => !checked.sources.has(id)) || [...newEntries].some((id) => !checkedEntries.has(id))) {
            throw new Error(`${path} 中新增区块格式不正确。`);
          }
        }
        return updated;
      });
    }
  }

  async importPending(captures: Capture[]): Promise<void> {
    const remaining: Capture[] = [];
    const months = new Map<string, Awaited<ReturnType<VaultLedger["month"]>>>();
    const loadMonth = async (date: string) => {
      const month = date.slice(0, 7);
      const data = months.get(month) ?? await this.month(month);
      months.set(month, data);
      return data;
    };
    for (const capture of captures) {
      const sourceMonth = await loadMonth(capture.date);
      if (!sourceMonth.sources.has(capture.id) && !sourceMonth.deletedSourceIds.has(capture.id)) {
        remaining.push(capture);
        continue;
      }
      for (const planned of capture.plan ?? []) {
        const data = await loadMonth(planned.date);
        if (!data.deletedIds.has(planned.id) && !data.entries.some(({ id, captureId }) => id === planned.id && captureId === capture.id)) {
          remaining.push(capture);
          break;
        }
      }
    }
    if (!remaining.length) return;
    await this.updateNote(inboxPath, inboxTitle, (content) => {
      const { drafts, issues } = readInbox(content);
      const invalidIds = new Set(issues.map(({ id }) => id));
      return appendBlocks(content, remaining.filter(({ id }) => !drafts.has(id) && !invalidIds.has(id)).map(formatDraft));
    });
  }

  private async changeSources(ids: ReadonlySet<string>, write: () => Promise<void>): Promise<void> {
    for (const id of ids) {
      if (this.changingSources.has(id)) throw new Error("这份原文正在处理，请稍后重试。");
    }
    for (const id of ids) this.changingSources.add(id);
    try {
      await write();
    } finally {
      for (const id of ids) this.changingSources.delete(id);
    }
  }

  private async hasOtherSourceReferences(entry: WorkEntry): Promise<boolean> {
    const inbox = this.vault.getFileByPath(inboxPath);
    if (inbox) {
      const { drafts, issues } = readInbox(await this.vault.read(inbox));
      if (drafts.has(entry.captureId) || issues.some(({ id }) => !id || id === entry.captureId)) return true;
    }

    // Look at the likely months first, and inspect other months only for this deletion.
    const months = this.vault.getFolderByPath(recordsRoot)?.children ?? [];
    const paths = new Set([entry.path, entry.sourcePath, ...months.map(({ path }) => path)]);
    for (const path of paths) {
      const month = monthAtPath(path);
      if (!month) continue;
      const file = this.vault.getFileByPath(path);
      if (!file) continue;
      const content = await this.vault.read(file);
      if (!content.includes(entry.captureId)) continue;
      const { entries, issues } = readMonth(content, month);
      if (issues.length || entries.some((other) => !(other.path === entry.path && other.id === entry.id) &&
          other.captureId === entry.captureId && other.sourcePath === entry.sourcePath)) return true;
    }
    return false;
  }

  private async month(month: string) {
    const text = await this.readNote(monthPath(month));
    if (this.lastMonth?.month !== month || this.lastMonth.text !== text) {
      this.lastMonth = { month, text, parsed: readMonth(text, month) };
    }
    return this.lastMonth.parsed;
  }

  private async readNote(path: string): Promise<string> {
    const file = this.vault.getFileByPath(path);
    return file ? this.vault.cachedRead(file) : "";
  }

  private async updateNote(path: string, initial: string, update: (text: string) => string): Promise<string> {
    const folder = path.slice(0, path.lastIndexOf("/"));
    await this.ensureFolder(folder);
    let current = this.vault.getFileByPath(path);
    if (!current) {
      const content = update(initial);
      if (content === initial) return initial;
      try {
        await this.vault.create(path, content);
        return content;
      } catch (error) {
        current = this.vault.getFileByPath(path);
        if (!current) throw error;
      }
    }
    return this.vault.process(current, update);
  }

  private async ensureFolder(path: string): Promise<void> {
    if (this.vault.getFolderByPath(path)) return;
    if (path !== ledgerRoot && path.includes("/")) await this.ensureFolder(path.slice(0, path.lastIndexOf("/")));
    try {
      await this.vault.createFolder(path);
    } catch (error) {
      if (!this.vault.getFolderByPath(path)) throw error;
    }
  }
}
