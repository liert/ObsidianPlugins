import { Notice, Plugin } from "obsidian";
import { importLegacy } from "./legacy-import";
import { WorkLedgerView, viewType } from "./ui/view";
import { errorText } from "./ui/actions";
import { VaultLedger } from "./vault-ledger";

export default class WorkLedgerPlugin extends Plugin {
  onload(): void {
    const ledger = new VaultLedger(this.app.vault);
    this.registerView(viewType, (leaf) => new WorkLedgerView(leaf, this.app, ledger));
    this.addRibbonIcon("notebook-pen", "打开 Work Ledger", () => void this.openWorkbench());
    this.addCommand({ id: "open-workbench", name: "打开工作台", callback: () => void this.openWorkbench() });
    this.addCommand({ id: "import-legacy", name: "导入旧版工作记录", callback: () => void this.migrate(ledger) });
  }

  private importing = false;

  private async migrate(ledger: VaultLedger): Promise<void> {
    if (this.importing) return;
    this.importing = true;
    try {
      const { vault, metadataCache, fileManager } = this.app;
      const result = await importLegacy(vault, ledger,
        (path, link) => metadataCache.getFirstLinkpathDest(link, path)?.path,
        (path, target, anchor, alias) => {
          const file = vault.getFileByPath(target);
          if (!file) throw new Error(`无法找到合并后的月度文件：${target}`);
          return fileManager.generateMarkdownLink(file, path, anchor, alias);
        });
      new Notice(`已核对 ${result.entries} 条旧记录、${result.sources} 份原文、${result.pending} 条草稿，更新了 ${result.reports} 份导出月报。`);
      if (result.missingSources) new Notice(`${result.missingSources} 条旧记录在迁移前已缺少原文。`);
    } catch (failure) {
      new Notice(errorText(failure));
    } finally {
      this.importing = false;
    }
  }

  private async openWorkbench(): Promise<void> {
    try {
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(viewType)[0];
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: viewType, active: true });
      }
      await workspace.revealLeaf(leaf);
    } catch (failure) {
      new Notice(errorText(failure));
    }
  }
}
