import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, BookOpen, CalendarDays, FileDown, FileText, NotebookPen, RefreshCw, Trash2 } from "lucide-react";
import { localDate, monthSchema, type ParseIssue, type WorkEntry } from "../records";
import { materialReport } from "../reports";
import { errorText, type LedgerActions, type LedgerRevision } from "./actions";
import { CapturePanel } from "./capture-panel";
import { formatDay, MonthCalendar } from "./month-calendar";
import { ParseWarnings } from "./parse-warnings";

const pages = [
  { id: "capture", title: "工作台", icon: NotebookPen },
  { id: "records", title: "工作记录", icon: BookOpen },
  { id: "report", title: "月报素材", icon: FileText },
] as const;

export function Workbench({ actions, revision }: { actions: LedgerActions; revision: LedgerRevision }) {
  const [page, setPage] = useState<(typeof pages)[number]["id"]>("capture");
  return <div className="wl-shell">
    <header className="wl-bar">
      <div className="wl-brand"><span className="wl-brand-mark"><NotebookPen /></span><strong>Work Ledger</strong></div>
      <nav aria-label="Work Ledger 导航">
        {pages.map(({ id, title, icon: Icon }) => <button key={id} type="button" className="wl-nav-button"
          aria-current={id === page ? "page" : undefined} onClick={() => setPage(id)}><Icon />{title}</button>)}
      </nav>
    </header>
    <main className="wl-main" aria-label={pages.find(({ id }) => id === page)?.title}>
      <div hidden={page !== "capture"}><CapturePanel actions={actions} revision={Math.max(revision.all, revision.inbox)} /></div>
      <div hidden={page === "capture"}>
        <MonthlyPanel actions={actions} revision={revision} active={page !== "capture"} showReport={page === "report"} />
      </div>
    </main>
  </div>;
}

function MonthlyPanel({ actions, revision, active, showReport }: {
  actions: LedgerActions; revision: LedgerRevision; active: boolean; showReport: boolean;
}) {
  const [selectedDate, setSelectedDate] = useState(() => localDate());
  const month = selectedDate.slice(0, 7);
  const currentRevision = Math.max(revision.all, revision.inbox, revision.months.get(month) ?? 0);
  const today = localDate();
  const [refresh, setRefresh] = useState(0);
  const [entries, setEntries] = useState<WorkEntry[]>([]);
  const [issues, setIssues] = useState<ParseIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [savedPath, setSavedPath] = useState("");

  useEffect(() => {
    if (!active || !month) return;
    let current = true;
    setLoading(true);
    setError("");
    void actions.entriesForMonth(month).then((data) => {
      if (!current) return;
      setEntries(data.entries);
      setIssues(data.issues);
    }).catch((failure: unknown) => {
      if (!current) return;
      setEntries([]);
      setIssues([]);
      setError(errorText(failure));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [actions, active, month, refresh, currentRevision]);

  const counts = new Map<string, number>();
  if (!loading) {
    for (const { date } of entries) counts.set(date, (counts.get(date) ?? 0) + 1);
  }

  function changeMonth(next: string) {
    if (next < "0001-01" || !monthSchema.safeParse(next).success) return;
    setSelectedDate(today.startsWith(`${next}-`) ? today : `${next}-01`);
    if (next === month) return;
    setLoading(true);
    setError("");
    setMessage("");
    setSavedPath("");
  }

  const report = showReport ? materialReport(month, entries) : null;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  async function open(action: () => Promise<void>) {
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  async function exportReport() {
    if (!report || exporting || loading || !entries.length) return;
    setError("");
    setMessage("");
    setExporting(true);
    try {
      const path = await actions.exportReport(report);
      setSavedPath(path);
      setMessage(`${report.month} 月报素材已保存到 Vault。`);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setExporting(false);
    }
  }

  async function deleteEntry(entry: WorkEntry) {
    await actions.deleteEntry(entry);
    setEntries((items) => items.filter((item) => item.path !== entry.path || item.id !== entry.id));
  }

  if (!report) return <div className="wl-stack wl-day-view">
    <MonthCalendar month={month} today={today} selected={selectedDate} counts={counts} loading={loading}
      onSelect={setSelectedDate} onMonthChange={changeMonth} onRefresh={() => setRefresh((value) => value + 1)} />
    {error && <p role="alert" className="wl-feedback wl-error">{error}</p>}
    {!loading && <ParseWarnings issues={issues} />}
    <DailyEntries key={selectedDate} date={selectedDate} loading={loading} error={Boolean(error)} partial={issues.length > 0}
      entries={entries.filter((entry) => entry.date === selectedDate)}
      openNote={(entry) => void open(() => actions.openEntry(entry))}
      openSource={(entry) => void open(() => actions.openSource(entry))}
      deleteEntry={deleteEntry} />
  </div>;

  return <div className="wl-stack">
    <div className="wl-card wl-toolbar">
      <div className="wl-filters">
        <label>月份<input type="month" min="0001-01" max="9999-12" value={month}
          onChange={(event) => changeMonth(event.target.value)} /></label>
      </div>
      <div className="wl-toolbar-actions">
        <button type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)}><RefreshCw />刷新</button>
        <button type="button" className="wl-primary" disabled={loading || exporting || !entries.length}
          onClick={() => void exportReport()}><FileDown />{exporting ? "保存中…" : "导出 Markdown"}</button>
      </div>
    </div>
    {error && <p role="alert" className="wl-feedback wl-error">{error}</p>}
    {!loading && <ParseWarnings issues={issues} />}
    {message && <div role="status" className="wl-feedback wl-saved"><span>{message}</span>{savedPath &&
      <button type="button" className="wl-quiet" onClick={() => void open(() => actions.openNote(savedPath))}>打开文件<ArrowUpRight /></button>}</div>}
    {loading ? <p role="status" className="wl-feedback">正在读取工作记录…</p> : entries.length === 0 ?
      <div className="wl-card wl-empty"><span className="wl-tile"><CalendarDays /></span>
        <h2>{issues.length ? "这个月没有可显示的记录" : "这个月还没有工作记录"}</h2>
        {!issues.length && <p>请 AI 写入一条记录，或在工作台确认一条草稿。</p>}</div> :
      <article className="wl-card wl-report">
        <h2>{month} 工作月报素材</h2>
        <p>{report.sections.length} 个项目 · {entries.length} 条工作记录</p>
        {report.sections.map(({ project: title, items }) => <section key={title}>
          <h3>{title}</h3>
          <ul>{items.map((item) => <li key={item.sourceIds.join(",")}>
            <span className="wl-multiline">{item.summary}</span>
            {item.sourceIds.map((id) => {
              const entry = byId.get(id);
              return entry && <button key={id} type="button" className="wl-quiet wl-source-link"
                onClick={() => void open(() => actions.openEntry(entry))}>查看记录<ArrowUpRight /></button>;
            })}
          </li>)}</ul>
        </section>)}
      </article>}
  </div>;
}

function DailyEntries({ date, entries, loading, error, partial, openNote, openSource, deleteEntry }: {
  date: string; entries: WorkEntry[]; loading: boolean; error: boolean; partial: boolean;
  openNote(entry: WorkEntry): void; openSource(entry: WorkEntry): void;
  deleteEntry(entry: WorkEntry): Promise<void>;
}) {
  const [project, setProject] = useState("");
  const [deleteCandidate, setDeleteCandidate] = useState<WorkEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteButton = useRef<HTMLButtonElement>(null);
  const dayHeading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const projects = [...new Set(entries.map((entry) => entry.project))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const filter = projects.length > 1 && projects.includes(project) ? project : "";
  const filtered = filter ? entries.filter((entry) => entry.project === filter) : entries;

  async function confirmDeletion() {
    if (!deleteCandidate || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteEntry(deleteCandidate);
      setDeleteCandidate(null);
      dayHeading.current?.focus();
    } catch (failure) {
      setDeleteError(errorText(failure));
    } finally {
      setDeleting(false);
    }
  }

  const deletionPanel = deleteCandidate && <div className="wl-delete-confirm" role="group" aria-label="确认删除记录">
    <p>删除这条记录？最后一条引用删除时会一并清理原文，已导出月报里的对应链接将失去定位。</p>
    {deleteError && <p role="alert" className="wl-error">{deleteError}</p>}
    <div className="wl-record-actions">
      <button type="button" disabled={deleting} autoFocus onClick={() => {
        setDeleteCandidate(null);
        deleteButton.current?.focus();
      }}>取消</button>
      <button type="button" className="wl-danger" disabled={deleting} onClick={() => void confirmDeletion()}>
        {deleting ? "删除中…" : deleteError ? "重试" : "确认删除"}
      </button>
    </div>
  </div>;

  return <section className="wl-card wl-daily" aria-labelledby={headingId}>
    <div className="wl-daily-head">
      <div className="wl-daily-date">
        <h2 id={headingId} ref={dayHeading} tabIndex={-1}><time dateTime={date}>{formatDay(date)}</time></h2>
        {!loading && filtered.length > 0 && <span className="wl-count">{filtered.length} 条记录</span>}
      </div>
      {!loading && projects.length > 1 && <select aria-label="筛选当天项目" value={filter}
        onChange={(event) => setProject(event.target.value)}>
        <option value="">全部项目</option>
        {projects.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>}
    </div>
    {loading ? <p role="status" className="wl-day-message">正在读取工作记录…</p> :
      error && !entries.length ? null : !filtered.length ? <p role="status" className="wl-day-message">
        {partial ? "当天没有可显示的记录。" : "当天没有工作记录。"}</p> :
      <ul className="wl-record-list">
        {filtered.map((entry) => <li key={entry.id} className="wl-record">
          <div><span className="wl-project">{entry.project}</span></div>
          <h3 className="wl-multiline">{entry.work}</h3>
          {entry.outcome && <p className="wl-multiline">{entry.outcome}</p>}
          {entry.evidence && <p className="wl-evidence wl-multiline">相关材料 · {entry.evidence}</p>}
          <div className="wl-record-actions">
            <button type="button" className="wl-quiet wl-source-link" onClick={() => openNote(entry)}>查看笔记<ArrowUpRight /></button>
            <button type="button" className="wl-quiet wl-source-link" onClick={() => openSource(entry)}>原始输入<ArrowUpRight /></button>
            <button type="button" className="wl-quiet wl-record-delete" aria-label={`删除记录：${entry.work}`}
              aria-expanded={deleteCandidate?.id === entry.id} disabled={deleting} onClick={(event) => {
                deleteButton.current = event.currentTarget;
                setDeleteCandidate(entry);
                setDeleteError("");
              }}><Trash2 />删除</button>
          </div>
          {deleteCandidate?.id === entry.id && deletionPanel}
        </li>)}
      </ul>}
    {!loading && deleteError && deleteCandidate && !filtered.some(({ id }) => id === deleteCandidate.id) && deletionPanel}
  </section>;
}
