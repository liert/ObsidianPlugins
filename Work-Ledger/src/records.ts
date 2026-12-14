import { z } from "zod";

export const maxCaptureLength = 16_000;
export const maxEntries = 20;
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);

const line = (limit: number) => z.string()
  .transform((value) => value.replace(/\s+/gu, " ").trim())
  .pipe(z.string().max(limit));

const multiline = (limit: number) => z.string()
  .transform((value) => value.replace(/\r\n?/gu, "\n").trim())
  .pipe(z.string().max(limit));

export const entrySchema = z.object({
  date: z.iso.date(),
  project: line(100).pipe(z.string().min(1)),
  work: multiline(1500).pipe(z.string().min(1)),
  outcome: multiline(1500),
  evidence: multiline(1000),
});

export const entriesSchema = z.array(entrySchema).min(1).max(maxEntries);
export const plannedEntrySchema = entrySchema.extend({ id: z.uuid() });

export type EntryDraft = z.infer<typeof entrySchema>;
export type PlannedEntry = z.infer<typeof plannedEntrySchema>;
export type WorkEntry = PlannedEntry & {
  path: string;
  captureId: string;
  sourcePath: string;
};

export type OriginalInput = {
  id: string;
  text: string;
  createdAt: string;
  date: string;
};

export type Capture = OriginalInput & {
  drafts?: EntryDraft[];
  plan?: PlannedEntry[];
};

export type ParseIssue = { path: string; line: number; message: string; id?: string };
export type MonthRead = { entries: WorkEntry[]; issues: ParseIssue[] };
export type InboxRead = { captures: Capture[]; issues: ParseIssue[] };

export function localDate(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function blankEntry(date: string): EntryDraft {
  return { date, project: "", work: "", outcome: "", evidence: "" };
}

export function compareEntries(first: WorkEntry, second: WorkEntry): number {
  return second.date.localeCompare(first.date) || first.id.localeCompare(second.id);
}

export function sameEntry(first: WorkEntry, second: WorkEntry): boolean {
  return first.id === second.id && first.path === second.path && first.date === second.date &&
    first.project === second.project && first.work === second.work && first.outcome === second.outcome &&
    first.evidence === second.evidence && first.captureId === second.captureId && first.sourcePath === second.sourcePath;
}
