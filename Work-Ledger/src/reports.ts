import { compareEntries, type WorkEntry } from "./records";

export type ReportItem = { summary: string; sourceIds: string[] };
export type ReportSection = { project: string; items: ReportItem[] };
export type MonthlyReport = { month: string; sections: ReportSection[]; entries: WorkEntry[] };

export function groupEntries(entries: WorkEntry[]): [string, WorkEntry[]][] {
  const groups = new Map<string, WorkEntry[]>();
  for (const entry of [...entries].sort(compareEntries)) {
    const group = groups.get(entry.project) ?? [];
    group.push(entry);
    groups.set(entry.project, group);
  }
  return [...groups].sort(([first], [second]) => first.localeCompare(second, "zh-CN"));
}

export function materialReport(month: string, entries: WorkEntry[]): MonthlyReport {
  return {
    month, entries, sections: groupEntries(entries).map(([project, group]) => ({
      project,
      items: group.map((entry) => ({
        summary: [`${entry.date.slice(5)} ${entry.work}`, entry.outcome && `结果：${entry.outcome}`,
          entry.evidence && `材料：${entry.evidence}`].filter(Boolean).join("\n"),
        sourceIds: [entry.id],
      })),
    })),
  };
}

function plainMarkdown(value: string): string {
  return value.replace(/[\\`*_\[\]<>#!|~$&^]/gu, "\\$&")
    .replace(/^(\s*)([-+]|\d+[.)])(?=\s)/u, (_match, indent: string, marker: string) =>
      `${indent}${marker.replace(/[-+.)]/u, "\\$&")}`);
}

export function reportMarkdown(report: MonthlyReport, linkFor: (entry: WorkEntry) => string): string {
  const entries = new Map(report.entries.map((entry) => [entry.id, entry]));
  const lines = [`# ${report.month} 工作月报素材`, ""];
  for (const section of report.sections) {
    lines.push(`## ${plainMarkdown(section.project)}`, "");
    for (const item of section.items) {
      const links = item.sourceIds.map((id) => {
        const entry = entries.get(id);
        if (!entry) throw new Error("月报引用的记录不存在，请重新生成。");
        return linkFor(entry);
      });
      const body = item.summary.split("\n").map(plainMarkdown).join("<br>\n  ");
      lines.push(`- ${body}（${links.join("、")}）`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
