import type { Capture, EntryDraft, InboxRead, MonthRead, WorkEntry } from "../records";
import type { MonthlyReport } from "../reports";

export type LedgerActions = {
  addCapture(text: string, date: string): Promise<Capture>;
  pendingCaptures(): Promise<InboxRead>;
  confirm(capture: Capture, drafts: EntryDraft[]): Promise<WorkEntry[]>;
  entriesForMonth(month: string): Promise<MonthRead>;
  deleteEntry(entry: WorkEntry): Promise<void>;
  exportReport(report: MonthlyReport): Promise<string>;
  openNote(path: string): Promise<void>;
  openEntry(entry: WorkEntry): Promise<void>;
  openSource(entry: WorkEntry): Promise<void>;
};

export type LedgerRevision = { all: number; inbox: number; months: ReadonlyMap<string, number> };

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请重试。";
}
