# Work Ledger

在对话中让 AI 写入工作，在 Obsidian 中按日历查看、回溯原文和导出月报素材。Work Ledger 读取 Vault 里的本地 Markdown，无需模型接口或密钥。

## 安装与使用

需要 Obsidian 1.8 或更新版本。在本目录运行 `npm ci` 和 `npm run build`，把 `dist/work-ledger` 文件夹复制到 Vault 的 `.obsidian/plugins/` 中。重载 Obsidian 后启用 **Work Ledger**，点击侧栏笔记图标或运行命令「Work Ledger: 打开工作台」。

- 让有 Vault 文件权限的 AI 读取此 `README.md`，然后说「帮我记一下今天的工作」。安装后的插件目录也包含这份说明。
- 在「工作记录」中点选日期，查看当天的记录及原文。每条记录右侧的「删除」需要确认。同一份原文的最后一条记录删除时，原文也会清理。已导出月报中的对应链接将失去定位。
- 在「待整理」里确认草稿。月报素材可按月份导出，里面的链接指向具体记录块。
- 月度文件或收件箱部分区块格式有误时，界面会标红提示文件和行号，其余有效区块仍可读取。

## 迁移旧版

原版目录为 `工作拾记/`。升级后，在命令面板运行「Work Ledger: 导入旧版工作记录」。它会按实际工作日期合并旧记录，保留原 ID 和原文，迁入未确认草稿，并改写旧版插件导出月报中可解析的旧记录链接。其他笔记中的旧引用需要另行检查。导入命令会保留旧碎片文件。确认日历、草稿和链接正确后，把旧版的 `工作记录/` 和 `原始输入/` 归档到 Vault 外；旧月报可以留在 Vault 中。

## 写入规则

以下路径均相对于目标 Vault。只在用户授权的 Vault 中操作。

| 路径 | 内容 |
|---|---|
| `Work Ledger/Records/YYYY-MM.md` | 当月工作记录和原文块 |
| `Work Ledger/Inbox.md` | 待确认草稿和尚在归档的批次 |
| `Work Ledger/Reports/` | 插件导出的月报素材 |

- 用户明确说「记下来」或「入库」时，按下文直接归档。需要核对时写成草稿。工作日期用用户当地时区下的实际发生日期；录入时间 `createdAt` 用 UTC ISO 8601 格式。
- 每段原文用一个 UUID，每条独立工作再用一个 UUID。沿用已有项目名称。结果、影响和材料只记录已知内容，未知留空。保留原文中的数字和链接。
- 保留已有 Markdown 内容，只新增或编辑指定块。写入前读取文件最新内容，写后检查同一 ID 只有一个块。若编辑期间文件被更新，重新读入并合并。一次记录只用一套 ID，失败重试时沿用。
- 月度文件里的 `work-ledger:deleted` 和 `work-ledger:deleted-source` 分别记录已删除的记录和原文 ID。保留这些标记，并为新记录和原文生成新 ID。
- 开始标记、结束标记和块 ID 必须从行首写起。开始标记里的 JSON 占一行。JSON 字符串中的 `-->` 写成 `--\u003e`。正文每行前加 `> `，空行也要加。不同块之间留一个空行。示例中的日期、ID、字段值均需要替换。
- 草稿的 `work`、`outcome`、`evidence` 字段用 JSON 的 `\n` 表示换行。月度记录中的对应字段从标签起始，其续行写成 `>   续行正文`。在引用前缀 `> ` 之后加的两个空格会被解析器移除，保留续行原有的缩进，即使正文恰好以字段标签开头也一样。

### 写入草稿

在 `Work Ledger/Inbox.md` 追加 `draft` 块。新文件可以从 `# Work Ledger Inbox` 开始。`drafts` 可包含 1–20 条工作，每条必须提供 `date`、`project`、`work`、`outcome` 和 `evidence`。只保留原文、暂未整理时，可以省略 `drafts`。

```markdown
<!-- work-ledger:draft {"id":"61b3c7aa-c672-4f82-adba-ae64a7f0b6bf","date":"2026-12-14","createdAt":"2026-12-14T02:00:00.000Z","drafts":[{"date":"2026-12-14","project":"数据平台","work":"修复导入超时。","outcome":"修复 PR 已合并。","evidence":""}]} -->
> 今天修复了数据平台的导入超时，PR 已经合并。
<!-- /work-ledger -->
```

### 直接归档

1. 先把上面的草稿写入 `Inbox.md`，把 `drafts` 改成 `plan`，并给计划中的每条工作加一个独立的 `id`。中途失败时，可以在插件中继续确认。若同一 ID 已经在目标文件出现，核对内容并复用对应块。
2. 把一份 `source` 块追加到原文 `date` 对应的月度文件。把每个 `entry` 块追加到各自工作日期对应的月度文件。新文件可以从 `# YYYY-MM` 开始。同月的原文和工作记录一次写入。跨月时，每条 `entry` 的 `sourceMonth` 都指向原文所在月份。
3. 确认所需块都已落盘后，从 `Inbox.md` 移除这次的 `draft` 块，保留其他草稿。向用户提供具体记录的块链接。

`source` 块保留用户原话，`entry` 块保留固定正文标签。原文和工作记录各用自己的块 ID。

```markdown
<!-- work-ledger:source {"id":"61b3c7aa-c672-4f82-adba-ae64a7f0b6bf","date":"2026-12-14","createdAt":"2026-12-14T02:00:00.000Z"} -->
> 今天修复了数据平台的导入超时，PR 已经合并。

^wl-source-61b3c7aa-c672-4f82-adba-ae64a7f0b6bf

<!-- /work-ledger -->

<!-- work-ledger:entry {"id":"2d584932-a96b-4a5b-b13a-0eeccc9001a0","date":"2026-12-14","project":"数据平台","captureId":"61b3c7aa-c672-4f82-adba-ae64a7f0b6bf","sourceMonth":"2026-12"} -->
> 工作内容：修复导入超时。
>   排查并移除了重复查询。
> 结果与影响：修复 PR 已合并。
> 相关材料：
> 原文：[[Work Ledger/Records/2026-12#^wl-source-61b3c7aa-c672-4f82-adba-ae64a7f0b6bf|查看原文]]

^wl-entry-2d584932-a96b-4a5b-b13a-0eeccc9001a0

<!-- /work-ledger -->
```

### 整理报告

读取指定时间范围内的月度文件，或以插件导出的月报素材为索引。按项目汇总有据可查的成果，保留形如 `[[Work Ledger/Records/2026-12#^wl-entry-2d584932-a96b-4a5b-b13a-0eeccc9001a0]]` 的链接。日期跨月的原文由记录中的 `sourceMonth` 定位。
