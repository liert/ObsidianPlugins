import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { inlineReferences, parseReference } from "../src/reference";
import { EvidenceLinkUpdater, findMarkdownDestinations, relativeVaultPath } from "../src/rename";
import { TFile, TFolder } from "./support/obsidian";

function createVault(initial: Record<string, string>, defaultDatabase = "Evidence/evidence.json") {
  const contents = { ...initial };
  const files = new Map<string, TFile>(Object.keys(contents).map(path => [path, new TFile(path)]));
  let db = defaultDatabase;
  const cachedRead = vi.fn(async (file: TFile) => contents[file.path]!);
  const process = vi.fn(async (file: TFile, update: (text: string) => string) => {
    const updated = update(contents[file.path]!);
    contents[file.path] = updated;
    return updated;
  });
  const setDefaultDatabase = vi.fn(async (nextPath: string) => { db = nextPath; });
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
      getFiles: () => Array.from(files.values()),
      cachedRead,
      process
    }
  };
  const updater = new EvidenceLinkUpdater(app as unknown as App, () => db, setDefaultDatabase);

  function renameFile(oldPath: string, newPath: string): TFile {
    const file = files.get(oldPath)!;
    files.delete(oldPath);
    const content = contents[oldPath]!;
    delete contents[oldPath];
    file.path = newPath;
    const filename = newPath.split("/").pop()!;
    const dot = filename.lastIndexOf(".");
    file.extension = dot > 0 ? filename.slice(dot + 1) : "";
    file.basename = dot > 0 ? filename.slice(0, dot) : filename;
    files.set(newPath, file);
    contents[newPath] = content;
    return file;
  }

  function renameFolder(oldFolder: string, newFolder: string): { folder: TFolder; moved: { file: TFile; oldPath: string }[] } {
    const prefix = `${oldFolder}/`;
    const moved: { file: TFile; oldPath: string }[] = [];
    for (const oldPath of Array.from(files.keys())) {
      if (!oldPath.startsWith(prefix)) continue;
      const newPath = `${newFolder}${oldPath.slice(oldFolder.length)}`;
      moved.push({ file: renameFile(oldPath, newPath), oldPath });
    }
    const folder = new TFolder(newFolder, moved.map(item => item.file));
    return { folder, moved };
  }

  return { contents, files, cachedRead, process, updater, setDefaultDatabase, getDb: () => db, renameFile, renameFolder };
}

describe("Markdown destination scanning", () => {
  it("ignores frontmatter, fenced code, inline code, HTML comments, images, and escaped links", () => {
    const doc = [
      "---",
      "ref: \"[fm](evidence:Evidence/old.md)\"",
      "---",
      "`[inline-code](evidence:Evidence/old.md)`",
      "`` `[double](evidence:Evidence/old.md)` ``",
      "```markdown",
      "[fenced](evidence:Evidence/old.md)",
      "```",
      "````md",
      "```",
      "[nested-fence](evidence:Evidence/old.md)",
      "```",
      "````",
      "~~~",
      "[tilde-fence](evidence:Evidence/old.md)",
      "~~~",
      "> ```md",
      "> [quoted-fence](evidence:Evidence/old.md)",
      "> ```",
      "> [quoted-real](evidence:Evidence/old.md#q)",
      "<!-- [comment](evidence:Evidence/old.md) -->",
      "![image](evidence:Evidence/old.md)",
      "\\[escaped](evidence:Evidence/old.md)",
      "\\\\[unescaped](evidence:Evidence/old.md#u)",
      "[real](evidence:Evidence/old.md#r)"
    ].join("\n");

    const found = findMarkdownDestinations(doc).map(item => item.rawHref);
    expect(found).toEqual([
      "evidence:Evidence/old.md#q",
      "evidence:Evidence/old.md#u",
      "evidence:Evidence/old.md#r"
    ]);
  });

  it("handles inline code labels, tables, titles, unclosed backticks, and reference definitions", () => {
    const doc = [
      "| 函数 | 证据 |",
      "| --- | --- |",
      "| [`G12_RCService`](callchain:Evidence/db.json#G12_RCService) | [`arr[0]`](evidence:Evidence/old.md#sec \"说明\") |",
      "注意 ` 符号后的 [查看证据](evidence:Evidence/old.md#after-tick)",
      "[注]: [查看证据](evidence:Evidence/old.md#colon-line)",
      "[ref1]: evidence:Evidence/old.md#ref-heading",
      "[ref2]: <evidence:Evidence/My Old.md#My Heading> \"title\""
    ].join("\n");

    const found = findMarkdownDestinations(doc).map(item => item.rawHref);
    expect(found).toEqual([
      "callchain:Evidence/db.json#G12_RCService",
      "evidence:Evidence/old.md#sec",
      "evidence:Evidence/old.md#after-tick",
      "evidence:Evidence/old.md#colon-line",
      "evidence:Evidence/old.md#ref-heading",
      "<evidence:Evidence/My Old.md#My Heading>"
    ]);
  });

  it("computes explicit relative vault paths across folder depths", () => {
    expect(relativeVaultPath("Notes", "Notes/new.md")).toBe("./new.md");
    expect(relativeVaultPath("Notes", "Notes/Sub/new.md")).toBe("./Sub/new.md");
    expect(relativeVaultPath("Notes/Deep", "Evidence/new.md")).toBe("../../Evidence/new.md");
    expect(relativeVaultPath("", "Evidence/new.md")).toBe("./Evidence/new.md");
  });
});

describe("automatic link updates on rename", () => {
  it("updates evidence and callchain links across notes while preserving fragments, labels, titles and CRLF", async () => {
    const { contents, updater, renameFile } = createVault({
      "主文档.md": [
        "[查看推导](evidence:Evidence/详细证据.md#长度上限)",
        "[查看块](evidence:Evidence/详细证据.md#^boundary \"边界\")",
        "[`G12_RCService`](CALLCHAIN:Evidence/upgrade.json#G12_RCService)",
        "[ref]: evidence:Evidence/详细证据.md#结论"
      ].join("\r\n"),
      "Notes/Report.md": [
        "[根路径](evidence:/Evidence/详细证据.md#长度上限)",
        "[相对路径](evidence:../Evidence/详细证据.md#长度上限)",
        "[无前缀](evidence:Evidence/详细证据.md#长度上限)"
      ].join("\n"),
      "Evidence/详细证据.md": "# 长度上限\n内容 ^boundary\n",
      "Evidence/upgrade.json": JSON.stringify({ version: 1, records: {} })
    });

    const renamedMd = renameFile("Evidence/详细证据.md", "Evidence/边界推导.md");
    updater.handleRename(renamedMd, "Evidence/详细证据.md");
    await updater.flush();

    expect(contents["主文档.md"]).toBe([
      "[查看推导](evidence:Evidence/边界推导.md#长度上限)",
      "[查看块](evidence:Evidence/边界推导.md#^boundary \"边界\")",
      "[`G12_RCService`](CALLCHAIN:Evidence/upgrade.json#G12_RCService)",
      "[ref]: evidence:Evidence/边界推导.md#结论"
    ].join("\r\n"));
    expect(contents["Notes/Report.md"]).toBe([
      "[根路径](evidence:/Evidence/边界推导.md#长度上限)",
      "[相对路径](evidence:../Evidence/边界推导.md#长度上限)",
      "[无前缀](evidence:Evidence/边界推导.md#长度上限)"
    ].join("\n"));

    const renamedJson = renameFile("Evidence/upgrade.json", "Evidence/firmware.json");
    updater.handleRename(renamedJson, "Evidence/upgrade.json");
    await updater.flush();

    expect(contents["主文档.md"]).toContain("[`G12_RCService`](CALLCHAIN:Evidence/firmware.json#G12_RCService)");
  });

  it("handles spaces, parentheses, hashes, percent signs and angle-bracketed destinations cleanly", async () => {
    const { contents, updater, renameFile } = createVault({
      "Main.md": [
        "[bare](evidence:Evidence/Old.md#Length%20limit)",
        "[angle](<evidence:Evidence/Old.md#Length limit>)",
        "[encoded](evidence:Evidence/%E8%AF%81%E6%8D%AE.md#%E6%A0%87%E9%A2%98)"
      ].join("\n"),
      "Evidence/Old.md": "# Length limit\n",
      "Evidence/证据.md": "# 标题\n"
    });

    const renamed1 = renameFile("Evidence/Old.md", "Evidence/New (v2) #1 50%.md");
    updater.handleRename(renamed1, "Evidence/Old.md");
    await updater.flush();

    const lines = contents["Main.md"]!.split("\n");
    expect(lines[0]).toBe("[bare](evidence:Evidence/New%20%28v2%29%20%231%2050%25.md#Length%20limit)");
    expect(lines[1]).toBe("[angle](<evidence:Evidence/New (v2) %231 50%25.md#Length limit>)");
    // Verify both rewritten forms still parse in Live Preview and parseReference.
    const parsedBare = inlineReferences(lines[0]!);
    const parsedAngle = inlineReferences(lines[1]!);
    expect(parsedBare).toHaveLength(1);
    expect(parsedAngle).toHaveLength(1);
    expect(parseReference(parsedBare[0]!.href)).toEqual({
      kind: "evidence",
      path: "Evidence/New (v2) #1 50%.md",
      fragment: "Length limit"
    });
    expect(parseReference(parsedAngle[0]!.href)).toEqual({
      kind: "evidence",
      path: "Evidence/New (v2) #1 50%.md",
      fragment: "Length limit"
    });

    const renamed2 = renameFile("Evidence/证据.md", "Evidence/新证据.md");
    updater.handleRename(renamed2, "Evidence/证据.md");
    await updater.flush();
    expect(contents["Main.md"]!.split("\n")[2]).toBe("[encoded](evidence:Evidence/新证据.md#%E6%A0%87%E9%A2%98)");
  });

  it("handles case-only renames", async () => {
    const { contents, updater, renameFile } = createVault({
      "Main.md": "[查看](evidence:Evidence/Proof.md#Sec)",
      "Evidence/Proof.md": "# Sec\n"
    });
    const renamed = renameFile("Evidence/Proof.md", "Evidence/proof.md");
    updater.handleRename(renamed, "Evidence/Proof.md");
    await updater.flush();
    expect(contents["Main.md"]).toBe("[查看](evidence:Evidence/proof.md#Sec)");
  });

  it("updates defaultDatabase setting when the default JSON database is renamed while keeping #id links", async () => {
    const { contents, updater, renameFile, setDefaultDatabase, getDb } = createVault({
      "Main.md": "[默认](evidence:#limit) · [显式](callchain:Evidence/evidence.json#limit)",
      "Evidence/evidence.json": JSON.stringify({ version: 1, records: {} })
    }, "Evidence/evidence.json");

    const renamed = renameFile("Evidence/evidence.json", "Evidence/main-db.json");
    updater.handleRename(renamed, "Evidence/evidence.json");
    await updater.flush();

    expect(setDefaultDatabase).toHaveBeenCalledWith("Evidence/main-db.json");
    expect(getDb()).toBe("Evidence/main-db.json");
    expect(contents["Main.md"]).toBe("[默认](evidence:#limit) · [显式](callchain:Evidence/main-db.json#limit)");
  });

  it("respects local shadowing and upgrades to root-prefixed path if a new name would be shadowed", async () => {
    const { contents, updater, renameFile } = createVault({
      "Notes/Report.md": "[本地](evidence:proof.md) · [根文件](evidence:Evidence/old.md)",
      "Notes/proof.md": "local",
      "proof.md": "root",
      "Notes/Evidence/new.md": "local-shadow",
      "Evidence/old.md": "root-target"
    });

    const renamedRoot = renameFile("proof.md", "proof-v2.md");
    updater.handleRename(renamedRoot, "proof.md");
    await updater.flush();
    // Notes/Report.md's `proof.md` pointed to Notes/proof.md, NOT root proof.md.
    expect(contents["Notes/Report.md"]).toBe("[本地](evidence:proof.md) · [根文件](evidence:Evidence/old.md)");

    const renamedTarget = renameFile("Evidence/old.md", "Evidence/new.md");
    updater.handleRename(renamedTarget, "Evidence/old.md");
    await updater.flush();
    // Bare `Evidence/new.md` would be shadowed by `Notes/Evidence/new.md`, so upgrade to `/Evidence/new.md`.
    expect(contents["Notes/Report.md"]).toBe("[本地](evidence:proof.md) · [根文件](evidence:/Evidence/new.md)");
  });

  it("preserves local bare style within the same folder and switches to vault path when moved out", async () => {
    const { contents, updater, renameFile } = createVault({
      "Notes/Report.md": "[同目录](evidence:local.md) · [子目录](evidence:./sub/child.md)",
      "Notes/local.md": "a",
      "Notes/sub/child.md": "b"
    });

    const renamed1 = renameFile("Notes/local.md", "Notes/local-v2.md");
    updater.handleRename(renamed1, "Notes/local.md");
    await updater.flush();
    expect(contents["Notes/Report.md"]).toBe("[同目录](evidence:local-v2.md) · [子目录](evidence:./sub/child.md)");

    const moved1 = renameFile("Notes/local-v2.md", "Archive/local-v2.md");
    const moved2 = renameFile("Notes/sub/child.md", "Archive/child.md");
    updater.handleRename(moved1, "Notes/local-v2.md");
    updater.handleRename(moved2, "Notes/sub/child.md");
    await updater.flush();
    expect(contents["Notes/Report.md"]).toBe("[同目录](evidence:Archive/local-v2.md) · [子目录](evidence:../Archive/child.md)");
  });

  it("updates relative links inside a source document when the source document itself moves to another folder", async () => {
    const { contents, updater, renameFile } = createVault({
      "Notes/Report.md": [
        "[同目录显式](evidence:./local.md)",
        "[同目录无前缀](evidence:local.md)",
        "[上级证据](callchain:../Evidence/db.json#id)",
        "[自引用](evidence:./Report.md#summary)",
        "[根回退](evidence:Evidence/db.json#id)"
      ].join("\n"),
      "Notes/local.md": "local",
      "Evidence/db.json": JSON.stringify({ version: 1, records: {} })
    });

    const moved = renameFile("Notes/Report.md", "Archive/2026/Final.md");
    updater.handleRename(moved, "Notes/Report.md");
    await updater.flush();

    expect(contents["Archive/2026/Final.md"]).toBe([
      "[同目录显式](evidence:../../Notes/local.md)",
      "[同目录无前缀](evidence:Notes/local.md)",
      "[上级证据](callchain:../../Evidence/db.json#id)",
      "[自引用](evidence:./Final.md#summary)",
      "[根回退](evidence:Evidence/db.json#id)"
    ].join("\n"));
  });

  it("batches folder renames without breaking sibling relative links or rewriting twice", async () => {
    const { contents, updater, renameFolder, process } = createVault({
      "Main.md": "[报告](evidence:Notes/Report.md) · [本地](evidence:Notes/local.md)",
      "Notes/Report.md": "[显式](evidence:./local.md) · [无前缀](evidence:local.md) · [上级](evidence:../Evidence/db.json#id)",
      "Notes/local.md": "sibling",
      "local.md": "root-same-name",
      "Evidence/db.json": JSON.stringify({ version: 1, records: {} })
    });

    const { folder, moved } = renameFolder("Notes", "Docs");
    // Simulate Obsidian firing rename for both child files and the folder synchronously.
    for (const item of moved) updater.handleRename(item.file, item.oldPath);
    updater.handleRename(folder, "Notes");
    await updater.flush();

    expect(contents["Main.md"]).toBe("[报告](evidence:Docs/Report.md) · [本地](evidence:Docs/local.md)");
    // Sibling links inside the renamed folder remain untouched even though root `local.md` exists.
    expect(contents["Docs/Report.md"]).toBe("[显式](evidence:./local.md) · [无前缀](evidence:local.md) · [上级](evidence:../Evidence/db.json#id)");
    // Main.md was processed only once for the whole folder rename batch.
    expect(process).toHaveBeenCalledTimes(1);
  });

  it("handles folder rename when only the TFolder event is delivered", async () => {
    const { contents, updater, renameFolder } = createVault({
      "Main.md": "[查看](evidence:Evidence/a.md#sec)",
      "Evidence/a.md": "# sec\n"
    });

    const { folder } = renameFolder("Evidence", "Refs");
    updater.handleRename(folder, "Evidence");
    await updater.flush();

    expect(contents["Main.md"]).toBe("[查看](evidence:Refs/a.md#sec)");
  });

  it("updates markdown evidence links inside v1 JSON evidence files without touching code/data sections", async () => {
    const db = {
      version: 1,
      extra: true,
      records: {
        limit: {
          title: "长度限制",
          evidence: [
            { title: "推导", kind: "markdown", content: "详见 [推导](evidence:详细证据.md#长度上限)" },
            { title: "代码", kind: "code", language: "c", content: "// [示例](evidence:详细证据.md#长度上限)" },
            { title: "数据", kind: "data", content: "[示例](evidence:详细证据.md#长度上限)" }
          ]
        }
      }
    };
    const originalJson = JSON.stringify(db, null, "\t").replace(/\n/g, "\r\n") + "\r\n";
    const { contents, updater, renameFile, process } = createVault({
      "Evidence/evidence.json": originalJson,
      "Evidence/other.json": "{\"notEvidence\": \"[x](evidence:详细证据.md)\"}",
      "Evidence/详细证据.md": "# 长度上限\n"
    });

    const renamed = renameFile("Evidence/详细证据.md", "Evidence/边界说明.md");
    updater.handleRename(renamed, "Evidence/详细证据.md");
    await updater.flush();

    const updated = JSON.parse(contents["Evidence/evidence.json"]!);
    expect(updated.extra).toBe(true);
    expect(updated.records.limit.evidence[0].content).toBe("详见 [推导](evidence:边界说明.md#长度上限)");
    expect(updated.records.limit.evidence[1].content).toBe("// [示例](evidence:详细证据.md#长度上限)");
    expect(updated.records.limit.evidence[2].content).toBe("[示例](evidence:详细证据.md#长度上限)");
    expect(contents["Evidence/evidence.json"]).toContain("\r\n\t\"version\"");
    expect(contents["Evidence/evidence.json"]!.endsWith("\r\n")).toBe(true);
    expect(contents["Evidence/other.json"]).toBe("{\"notEvidence\": \"[x](evidence:详细证据.md)\"}");
    expect(process).toHaveBeenCalledTimes(1);
  });

  it("skips non-evidence files, unaffected notes, malformed links, and stops after dispose", async () => {
    const { contents, updater, renameFile, cachedRead, process } = createVault({
      "Plain.md": "没有任何证据链接。",
      "Mixed.md": "[坏链接](evidence:bad%ZZ.md) · [越界](evidence:../../out.md) · [有效](evidence:Evidence/old.md)",
      "Evidence/old.md": "ok",
      "Assets/logo.png": "binary"
    });

    // Renaming an image does not read or process any files.
    const renamedImage = renameFile("Assets/logo.png", "Assets/banner.png");
    updater.handleRename(renamedImage, "Assets/logo.png");
    await updater.flush();
    expect(cachedRead).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();

    // Valid links update even when malformed links exist in the same file; unaffected notes are never processed.
    const renamed = renameFile("Evidence/old.md", "Evidence/new.md");
    updater.handleRename(renamed, "Evidence/old.md");
    await updater.flush();
    expect(contents["Mixed.md"]).toBe("[坏链接](evidence:bad%ZZ.md) · [越界](evidence:../../out.md) · [有效](evidence:Evidence/new.md)");
    expect(process).toHaveBeenCalledTimes(1);

    // After dispose, further renames are ignored.
    updater.dispose();
    const renamedAgain = renameFile("Evidence/new.md", "Evidence/final.md");
    updater.handleRename(renamedAgain, "Evidence/new.md");
    await updater.flush();
    expect(contents["Mixed.md"]).toContain("evidence:Evidence/new.md");
  });
});
