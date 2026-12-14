import { ItemView, parseLinktext, type App, type WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import { entryAnchor, inboxPath, ledgerRoot, monthAtPath, recordsRoot } from "../ledger-markdown";
import { reportMarkdown } from "../reports";
import type { VaultLedger } from "../vault-ledger";
import type { LedgerActions, LedgerRevision } from "./actions";
import { Workbench } from "./workbench";

export const viewType = "work-ledger-workbench";

export class WorkLedgerView extends ItemView {
  private reactRoot: Root | null = null;
  private clock = 0;
  private revision: LedgerRevision = { all: 0, inbox: 0, months: new Map() };
  private readonly changedPaths = new Set<string>();
  private timer: number | undefined;
  private readonly actions: LedgerActions;

  constructor(leaf: WorkspaceLeaf, app: App, ledger: VaultLedger) {
    super(leaf);
    const openNote = async (link: string) => {
      const { path } = parseLinktext(link);
      const file = app.vault.getFileByPath(path);
      if (!file) throw new Error("笔记已移动或删除，请刷新工作记录。");
      await app.workspace.openLinkText(link, "", "tab");
    };
    this.actions = {
      addCapture: (text, date) => ledger.addCapture(text, date),
      pendingCaptures: () => ledger.pendingCaptures(),
      confirm: (capture, drafts) => ledger.confirm(capture, drafts),
      entriesForMonth: (month) => ledger.entriesForMonth(month),
      deleteEntry: (entry) => ledger.deleteEntry(entry),
      exportReport: async (report) => {
        const file = await ledger.saveReport(report.month, (path) => reportMarkdown(report, (entry) => {
          const target = app.vault.getFileByPath(entry.path);
          if (!target) throw new Error("月报引用的笔记已移动或删除，请刷新后重新导出。");
          return app.fileManager.generateMarkdownLink(target, path, entryAnchor(entry.id), `工作记录 ${entry.date}`);
        }));
        return file.path;
      },
      openNote,
      openEntry: (entry) => openNote(`${entry.path}${entryAnchor(entry.id)}`),
      openSource: async (entry) => openNote(await ledger.sourceFor(entry)),
    };
    const vault = app.vault;
    this.registerEvent(vault.on("create", (file) => this.refreshFor(file.path)));
    this.registerEvent(vault.on("modify", (file) => this.refreshFor(file.path)));
    this.registerEvent(vault.on("delete", (file) => this.refreshFor(file.path)));
    this.registerEvent(vault.on("rename", (file, oldPath) => this.refreshFor(file.path, oldPath)));
  }

  getViewType(): string { return viewType; }
  getDisplayText(): string { return "Work Ledger"; }
  getIcon(): string { return "notebook-pen"; }

  async onOpen(): Promise<void> {
    this.contentEl.classList.add("work-ledger-view");
    this.reactRoot = createRoot(this.contentEl);
    this.renderWorkbench();
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.timer);
    this.changedPaths.clear();
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.contentEl.classList.remove("work-ledger-view");
  }

  private refreshFor(...paths: string[]) {
    if (!this.reactRoot) return;
    for (const path of paths) {
      if (path === ledgerRoot || path === recordsRoot || path === inboxPath || monthAtPath(path)) this.changedPaths.add(path);
    }
    if (!this.changedPaths.size) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const clock = ++this.clock;
      const months = new Map(this.revision.months);
      let { all, inbox } = this.revision;
      for (const path of this.changedPaths) {
        const month = monthAtPath(path);
        if (month) months.set(month, clock);
        else if (path === inboxPath) inbox = clock;
        else all = clock;
      }
      this.changedPaths.clear();
      this.revision = { all, inbox, months };
      this.renderWorkbench();
    }, 250);
  }

  private renderWorkbench() {
    this.reactRoot?.render(<Workbench actions={this.actions} revision={this.revision} />);
  }
}
