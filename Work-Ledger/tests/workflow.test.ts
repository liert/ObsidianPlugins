import { readFileSync } from "node:fs";
import type { Vault } from "obsidian";
import { describe, expect, it } from "vitest";
import { appendBlocks, entryAnchor, formatEntry, inboxPath, monthPath, readInbox, readMonth, sourceAnchor } from "../src/ledger-markdown";
import { importLegacy } from "../src/legacy-import";
import { materialReport, reportMarkdown } from "../src/reports";
import { VaultLedger } from "../src/vault-ledger";
import { FixtureVault } from "./vault-fixture";

const captureId = "61b3c7aa-c672-4f82-adba-ae64a7f0b6bf";
const entryId = "2d584932-a96b-4a5b-b13a-0eeccc9001a0";
const month = "2026-12";
const date = `${month}-14`;
const november = "2026-11";
const importDate = "2026-12-14T02:00:00.000Z";
const sourcePath = `工作拾记/原始输入/${month}/${captureId}.md`;
const legacyEntryPath = `工作拾记/工作记录/${month}/${entryId}.md`;
const input = "修复导入超时。\n\n<!-- /work-ledger -->\n这里的原文末尾需要保留空格  \n";
const draft = { date, project: "数据平台", work: "修复导入超时。", outcome: "PR 已合并。", evidence: "" };
const otherDraft = { ...draft, date: "2026-11-30", project: "发布工具", work: "确认验收范围。" };

function fixture() {
  const disk = new FixtureVault();
  const vault = disk as unknown as Vault;
  return { disk, vault, ledger: new VaultLedger(vault) };
}

describe("Work Ledger 月度存储", () => {
  it("读取 README 中实际供 AI 使用的草稿与直接写入格式", async () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const [draftExample, archivedExample] = [...readme.matchAll(/```markdown\r?\n([\s\S]*?)```/gu)].map((match) => match[1]);
    if (!draftExample || !archivedExample) throw new Error("README 缺少写入规则示例");
    expect(readInbox(draftExample.replace(/\r?\n/gu, "\r\n")).drafts.get(captureId)?.capture.drafts).toHaveLength(1);
    expect(readMonth(archivedExample, month)).toMatchObject({ entries: [expect.objectContaining({ id: entryId })], issues: [] });

    const { disk, ledger } = fixture();
    await disk.createFolder("Work Ledger");
    await disk.createFolder("Work Ledger/Records");
    await disk.create(monthPath(month), archivedExample);
    expect((await ledger.entriesForMonth(month)).entries).toHaveLength(1);
  });

  it("按实际工作日期跨月归档，原文只保存一次，月报链接可以定位记录块", async () => {
    const { disk, ledger } = fixture();
    const source = await ledger.addCapture(input, date);
    expect((await ledger.pendingCaptures()).captures[0]?.text).toBe(input);
    const entries = await ledger.confirm(source, [draft, otherDraft]);
    expect(entries).toHaveLength(2);
    expect(await ledger.pendingCaptures()).toEqual({ captures: [], issues: [] });
    const { entries: [previous] } = await ledger.entriesForMonth(november);
    if (!previous) throw new Error("未读取到上个月记录");
    expect(previous.project).toBe("发布工具");
    expect(await ledger.sourceFor(previous)).toBe(`${monthPath(month)}${sourceAnchor(source.id)}`);
    expect(readMonth(disk.getFileByPath(monthPath(november))?.content ?? "", november).sources.size).toBe(0);
    const currentFile = disk.getFileByPath(monthPath(month));
    if (!currentFile) throw new Error("缺少归档文件");
    expect(readMonth(currentFile.content, month).sources.get(source.id)?.text).toBe(input);

    const report = materialReport(november, [previous]);
    const saved = await ledger.saveReport(november, () => reportMarkdown(report, (entry) => `[[${entry.path}${entryAnchor(entry.id)}]]`));
    expect(saved.path).toMatch(/^Work Ledger\/Reports\/2026-11/u);
    expect(disk.getFileByPath(saved.path)?.content).toContain(`${monthPath(november)}${entryAnchor(previous.id)}`);
  });

  it("切月只读目标月和共享收件箱，归档不会为单条工作创建文件", async () => {
    const { disk, ledger } = fixture();
    const source = await ledger.addCapture("分两个月记。", date);
    await ledger.confirm(source, [draft, { ...draft, project: "另一项目" }, otherDraft]);
    expect(disk.getFolderByPath("Work Ledger/Records")?.children.map((file) => file.path)).toEqual([monthPath(month), monthPath(november)]);
    disk.reads.length = 0;
    expect((await ledger.entriesForMonth(november)).entries).toHaveLength(1);
    expect(disk.reads).toEqual([monthPath(november), inboxPath]);
    disk.reads.length = 0;
    expect(await ledger.entriesForMonth("2025-01")).toEqual({ entries: [], issues: [] });
    expect(disk.reads).toEqual([]);
  });

  it("归档过程中断后保留计划并隐藏未提交记录，重试不会产生重复块", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture(input, date);
    disk.remainingRecordWrites = 1;
    await expect(ledger.confirm(capture, [draft, otherDraft])).rejects.toThrow("simulated write failure");
    expect((await ledger.entriesForMonth(month)).entries).toEqual([]);
    const { captures: [pending] } = await ledger.pendingCaptures();
    if (!pending?.plan) throw new Error("未保存中断的确认计划");
    disk.remainingRecordWrites = Infinity;
    const saved = await ledger.confirm(pending, pending.plan);
    expect(saved.map((entry) => entry.id)).toEqual(pending.plan.map((entry) => entry.id));
    expect((await ledger.entriesForMonth(month)).entries).toHaveLength(1);
    expect((await ledger.entriesForMonth(november)).entries).toHaveLength(1);
  });

  it("拒绝用插件里已经过期的草稿覆盖 AI 更新后的版本", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("第一版原文。", date);
    const inbox = disk.getFileByPath(inboxPath);
    if (!inbox) throw new Error("未创建收件箱");
    inbox.content = inbox.content.replace("第一版原文。", "AI 更新的原文。");
    await expect(ledger.confirm(capture, [draft])).rejects.toThrow("原文已变更");
    expect((await ledger.pendingCaptures()).captures[0]?.text).toBe("AI 更新的原文。");
    expect((await ledger.entriesForMonth(month)).entries).toEqual([]);
  });

  it("只删除指定记录，保留同月其他内容，并避免重试归档时恢复已删除记录", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("原文由两条记录共用。", date);
    const [target, sibling] = await ledger.confirm(capture, [draft, { ...draft, work: "保留另一项工作。" }]);
    const file = disk.getFileByPath(monthPath(month));
    if (!target || !sibling || !file) throw new Error("缺少测试记录");
    file.content = file.content.replace(/\n/gu, "\r\n") + "\r\n自定义笔记，不属于工作记录。\r\n";

    await ledger.deleteEntry(target);
    const afterDelete = file.content;
    expect(afterDelete).not.toContain(target.work);
    expect(afterDelete).not.toContain(target.id + "\r\n");
    expect(afterDelete).toContain("\r\n自定义笔记，不属于工作记录。\r\n");
    expect(readMonth(afterDelete, month).sources.get(capture.id)?.text).toBe(capture.text);
    expect((await ledger.entriesForMonth(month)).entries).toEqual([sibling]);

    await ledger.deleteEntry(target);
    await ledger.archive([], [target]);
    expect(file.content).toBe(afterDelete);

    disk.remainingRecordWrites = 1;
    await ledger.deleteEntry(sibling);
    expect(readMonth(file.content, month).sources.has(capture.id)).toBe(false);
    expect(file.content).not.toContain(capture.text);
    expect(file.content).not.toContain(sourceAnchor(capture.id).slice(1));
    expect(file.content).toContain("\r\n自定义笔记，不属于工作记录。\r\n");
    expect((await ledger.entriesForMonth(month)).entries).toEqual([]);

    const cleaned = file.content;
    await ledger.archive([capture], [target, sibling]);
    expect(file.content).toBe(cleaned);
  });

  it("保留跨月共享原文，最后一条删除后可重试清理跨月原文", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("仅用于这两条工作。", date);
    const [current, older] = await ledger.confirm(capture, [draft, otherDraft]);
    const source = disk.getFileByPath(monthPath(month));
    if (!current || !older || !source) throw new Error("缺少跨月测试记录");

    await ledger.deleteEntry(current);
    expect(await ledger.sourceFor(older)).toBe(`${monthPath(month)}${sourceAnchor(capture.id)}`);
    expect(source.content).toContain(capture.text);

    disk.remainingRecordWrites = 1;
    await expect(ledger.deleteEntry(older)).rejects.toThrow("跨月原文清理失败");
    expect((await ledger.entriesForMonth(november)).entries).toEqual([]);
    expect(source.content).toContain(capture.text);

    disk.remainingRecordWrites = Infinity;
    await ledger.deleteEntry(older);
    expect(source.content).not.toContain(capture.text);
    expect(readMonth(source.content, month).deletedSourceIds.has(capture.id)).toBe(true);
  });

  it("打开删除确认后如果记录被外部更新，保留最新记录", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("原文。", date);
    const [entry] = await ledger.confirm(capture, [draft]);
    const file = disk.getFileByPath(monthPath(month));
    if (!entry || !file) throw new Error("缺少测试记录");
    file.content = file.content.replace(draft.work, "更新了工作内容。");

    await expect(ledger.deleteEntry(entry)).rejects.toThrow("这条记录已更新");
    expect((await ledger.entriesForMonth(month)).entries).toEqual([expect.objectContaining({ work: "更新了工作内容。" })]);
  });

  it("合并旧碎片，保留原文和稳定 ID，重写两种旧月报链接，重复导入不重复写入", async () => {
    const { disk, vault, ledger } = fixture();
    for (const path of ["工作拾记", "工作拾记/原始输入", `工作拾记/原始输入/${month}`, "工作拾记/工作记录",
      `工作拾记/工作记录/${month}`, "工作拾记/月报"]) await disk.createFolder(path);
    await disk.create(sourcePath, `---\nkind: work-ledger-capture\nid: "${captureId}"\ncreatedAt: "${importDate}"\ndate: "${date}"\ncompleted: true\n---\n${input}`);
    await disk.create(legacyEntryPath, `---\nkind: work-ledger-entry\nid: "${entryId}"\ndate: "${date}"\nproject: "数据平台"\ncaptureId: "${captureId}"\nsourcePath: "${sourcePath}"\n---\n## 工作内容\n\n修复导入超时。\n`);
    const reportPath = "工作拾记/月报/2026-12 月报-deadbeef.md";
    const report = await disk.create(reportPath, `# 月报\n- [[${entryId}|工作记录 A]]\n- [工作记录 B](${encodeURI(`../工作记录/${month}/${entryId}.md`)})\n- [[无关内容]]\n`);
    const resolve = (_reportPath: string, link: string) => link === entryId || link.endsWith(`${entryId}.md`) ? legacyEntryPath : undefined;
    const link = (_reportPath: string, path: string, anchor: string, alias: string) => `[[${path}${anchor}|${alias}]]`;

    expect(await importLegacy(vault, ledger, resolve, link)).toEqual({ entries: 1, sources: 1, pending: 0, reports: 1, missingSources: 0 });
    expect(disk.getFileByPath(legacyEntryPath)).toBeTruthy();
    expect(report.content).toContain(`${entryAnchor(entryId)}|工作记录 A`);
    expect(report.content).toContain(`${entryAnchor(entryId)}|工作记录 B`);
    expect(report.content).toContain("[[无关内容]]");
    expect((await importLegacy(vault, ledger, resolve, link)).reports).toBe(0);
    expect((await ledger.entriesForMonth(month)).entries).toEqual([expect.objectContaining({ id: entryId })]);
  });

  it("分别标记坏块，在缺失结束标记后继续读取正常记录", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("原文。", date);
    const [entry] = await ledger.confirm(capture, [draft]);
    const file = disk.getFileByPath(monthPath(month));
    if (!entry || !file) throw new Error("缺少记录");
    const missingEnd = formatEntry({ ...entry, id: captureId }).replace(/\n<!-- \/work-ledger -->$/u, "");
    const invalidJson = '<!-- work-ledger:entry {"date":} -->\n<!-- /work-ledger -->';
    const invalidFields = formatEntry({ ...entry, id: crypto.randomUUID() }).replace(`"date":"${date}"`, '"date":"错误日期"');
    const following = { ...entry, id: crypto.randomUUID(), work: "坏块后的正常工作。" };
    const appended = [missingEnd, invalidJson, invalidFields, formatEntry(following)];
    file.content = appendBlocks(file.content, appended).replace(/\n/gu, "\r\n");
    const snapshot = file.content;

    const result = await ledger.entriesForMonth(month);
    expect(result.entries).toHaveLength(2);
    expect(result.entries).toContainEqual(following);
    const originalLines = snapshot.split("\r\n");
    expect(result.issues.map(({ path, line }) => [path, line])).toEqual(appended.slice(0, 3).map((block) =>
      [file.path, originalLines.indexOf(block.split("\n")[0] ?? "") + 1]));
    expect(result.issues.map(({ message }) => message)).toEqual([
      "缺少区块结束标记。", "区块标记中的 JSON 无效。", "字段 date 的值无效。",
    ]);
    expect(file.content).toBe(snapshot);

    const otherCapture = await ledger.addCapture("另一次输入。", date);
    await ledger.confirm(otherCapture, [{ ...draft, work: "继续追加正常记录。" }]);
    expect((await ledger.entriesForMonth(month)).entries).toHaveLength(3);
    expect((await ledger.entriesForMonth(month)).issues).toHaveLength(3);
  });

  it("坏草稿不会阻断其他草稿或月度记录", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("原文。", date);
    await ledger.confirm(capture, [draft]);
    const next = await ledger.addCapture("有效草稿。", date);
    const inbox = disk.getFileByPath(inboxPath);
    if (!inbox) throw new Error("缺少收件箱");
    inbox.content = appendBlocks(inbox.content, ['<!-- work-ledger:draft {"broken":} -->\n<!-- /work-ledger -->']);
    expect((await ledger.pendingCaptures()).captures).toEqual([next]);
    expect((await ledger.entriesForMonth(month))).toMatchObject({ entries: [expect.anything()],
      issues: [expect.objectContaining({ path: inboxPath })] });
    await ledger.confirm(next, [draft]);
    expect((await ledger.entriesForMonth(month)).entries).toHaveLength(2);
  });

  it("保存并读回多行字段，保留空行、续行缩进和与字段标签相同的正文", async () => {
    const { disk, ledger } = fixture();
    const capture = await ledger.addCapture("原文。", date);
    const fields = {
      ...draft, work: "定位问题\r\n\r\n结果与影响：这行属于工作内容\r\n  保留缩进",
      outcome: "完成修复\n等待复查", evidence: "PR #123\n工单 ABC-321",
    };
    const [entry] = await ledger.confirm(capture, [fields]);
    const fromVault = await ledger.entriesForMonth(month);
    expect(fromVault).toEqual({ entries: [entry], issues: [] });
    expect(fromVault.entries[0]).toMatchObject({ ...fields, work: fields.work.replace(/\r\n/gu, "\n") });
    expect(disk.getFileByPath(monthPath(month))?.content).toContain(">   结果与影响：这行属于工作内容");
    const output = reportMarkdown(materialReport(month, fromVault.entries), () => "[[工作记录]]");
    expect(output).toContain("定位问题<br>\n  <br>\n  结果与影响：这行属于工作内容");
    expect(output).toContain("等待复查<br>\n  材料：PR \\#123<br>\n  工单 ABC-321");
  });
});
