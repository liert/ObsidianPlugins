import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Inbox, PenLine, Plus, RefreshCw, Trash2 } from "lucide-react";
import { blankEntry, entriesSchema, localDate, maxCaptureLength, maxEntries, type Capture, type EntryDraft, type ParseIssue } from "../records";
import { errorText, type LedgerActions } from "./actions";
import { ParseWarnings } from "./parse-warnings";

type Draft = { key: string; fields: EntryDraft };
const draftRow = (fields: EntryDraft): Draft => ({ key: crypto.randomUUID(), fields });

export function CapturePanel({ actions, revision }: { actions: LedgerActions; revision: number }) {
  const [text, setText] = useState("");
  const [date, setDate] = useState(() => localDate());
  const [inbox, setInbox] = useState<Capture[]>([]);
  const [issues, setIssues] = useState<ParseIssue[]>([]);
  const [active, setActive] = useState<Capture | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    void actions.pendingCaptures().then(({ captures, issues }) => {
      if (!current) return;
      setInbox(captures);
      setIssues(issues);
    }).catch((failure: unknown) => {
      if (current) setError(errorText(failure));
    });
    return () => { current = false; };
  }, [actions, refresh, revision]);

  function openCapture(capture: Capture) {
    setError("");
    setStatus("");
    setActive(capture);
    setDrafts((capture.plan ?? capture.drafts)?.map(draftRow) ?? [draftRow(blankEntry(capture.date))]);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || !date || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const capture = await actions.addCapture(text, date);
      setInbox((items) => [capture, ...items.filter((item) => item.id !== capture.id)]);
      setText("");
      setDate(localDate());
      openCapture(capture);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setStatus("");
      setBusy(false);
    }
  }

  function update(key: string, field: keyof EntryDraft, value: string) {
    setDrafts((rows) => rows.map((row) => row.key === key
      ? { ...row, fields: { ...row.fields, [field]: value } }
      : row));
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active || busy) return;
    const result = entriesSchema.safeParse(drafts.map((row) => row.fields));
    if (!result.success) {
      setError("请为每一条记录填写有效的日期、项目和工作内容。");
      return;
    }
    setError("");
    setStatus("正在写入工作记录…");
    setBusy(true);
    try {
      const saved = await actions.confirm(active, result.data);
      setInbox((items) => items.filter((item) => item.id !== active.id));
      setActive(null);
      setDrafts([]);
      setStatus(`已确认 ${saved.length} 条工作记录。`);
    } catch (failure) {
      setError(errorText(failure));
      setStatus("");
      try {
        const pending = await actions.pendingCaptures();
        setInbox(pending.captures);
        setIssues(pending.issues);
        const saved = pending.captures.find((capture) => capture.id === active.id);
        if (saved?.plan) {
          setActive(saved);
          setDrafts(saved.plan.map(draftRow));
        }
      } catch {
        // Keep the current form and the original error if the vault cannot be read yet.
      }
    } finally {
      setBusy(false);
    }
  }

  const mayReplace = drafts.every(({ fields }) => !fields.project && !fields.work && !fields.outcome && !fields.evidence);

  return <div className="wl-capture-layout">
    <div className="wl-stack">
      {active ? <form className="wl-card wl-review" onSubmit={(event) => void confirm(event)}>
        <div className="wl-card-head">
          <div>
            <h2>{active.plan ? "继续确认" : "确认工作记录"}</h2>
            <p>{active.plan ? "继续写入上次提交的记录。" : "核对项目、日期和结果，再保存到工作记录。"}</p>
          </div>
          <button type="button" disabled={busy} className="wl-quiet" onClick={() => {
            setActive(null);
            setDrafts([]);
            setError("");
            setStatus("");
          }}><ArrowLeft />返回</button>
        </div>
        <details className="wl-original">
          <summary>查看原始输入</summary>
          <p>{active.text}</p>
        </details>
        {mayReplace && !active.plan && <div className="wl-review-tools">
          <button type="button" disabled={busy} onClick={() => {
            const first = drafts[0];
            if (first) update(first.key, "work", active.text.slice(0, 1500));
          }}>把原文填入工作内容</button>
        </div>}
        <fieldset className="wl-fields" disabled={busy || Boolean(active.plan)}>
          {drafts.map(({ key, fields }, index) => <div className="wl-draft" key={key}>
            <div className="wl-draft-head">
              <strong>{fields.project.trim() || `工作记录 ${index + 1}`}</strong>
              {drafts.length > 1 && <button type="button" className="wl-icon-button wl-quiet"
                aria-label={`移除第 ${index + 1} 条草稿`} onClick={() => setDrafts((rows) => rows.filter((row) => row.key !== key))}>
                <Trash2 />
              </button>}
            </div>
            <div className="wl-two-columns">
              <label>项目<input required maxLength={100} value={fields.project} placeholder="例如：数据平台"
                onChange={(event) => update(key, "project", event.target.value)} /></label>
              <label>工作日期<input required type="date" value={fields.date}
                onChange={(event) => update(key, "date", event.target.value)} /></label>
            </div>
            <label>工作内容<textarea required rows={2} maxLength={1500} value={fields.work}
              onChange={(event) => update(key, "work", event.target.value)} /></label>
            <label>结果与影响<textarea rows={2} maxLength={1500} value={fields.outcome}
              onChange={(event) => update(key, "outcome", event.target.value)} /></label>
            <label>相关材料<textarea maxLength={1000} rows={2} value={fields.evidence} placeholder="PR、工单或文档链接"
              onChange={(event) => update(key, "evidence", event.target.value)} /></label>
          </div>)}
          <button type="button" disabled={drafts.length >= maxEntries} onClick={() =>
            setDrafts((rows) => [...rows, draftRow(blankEntry(active.date))])}><Plus />添加一条</button>
        </fieldset>
        <button type="submit" disabled={busy} className="wl-primary"><ArrowRight />{active.plan ? "继续写入" : "确认入库"}</button>
      </form> : <form className="wl-card wl-compose" onSubmit={(event) => void save(event)}>
        <div className="wl-card-head">
          <div className="wl-heading-with-icon"><span className="wl-tile"><PenLine /></span><div>
            <h2>随手记一笔</h2><p>写下做了什么、有什么结果，或贴上相关材料。</p>
          </div></div>
          <label className="wl-date">工作日期<input required type="date" value={date} disabled={busy}
            onChange={(event) => setDate(event.target.value)} /></label>
        </div>
        <textarea className="wl-compose-input" aria-label="工作原文" required rows={7} maxLength={maxCaptureLength}
          value={text} disabled={busy} onChange={(event) => setText(event.target.value)}
          placeholder="例如：排查了数据平台的导入超时，定位到重复查询，修复 PR 已合并。下午和产品确认了新版验收范围。" />
        <div className="wl-compose-actions">
          <button type="submit" disabled={busy || !text.trim()} className="wl-primary"><ArrowRight />保存原文并整理</button>
        </div>
      </form>}
      {status && <p role="status" className="wl-feedback">{status}</p>}
      {error && <p role="alert" className="wl-feedback wl-error">{error}</p>}
    </div>

    <aside className="wl-card wl-inbox" aria-label="待整理收件箱">
      <div className="wl-card-head">
        <div className="wl-heading-with-icon"><span className="wl-tile"><Inbox /></span>
          <div><h2>待整理</h2><p>{inbox.length} 条原始输入</p></div>
        </div>
        <button type="button" className="wl-quiet wl-icon-button" disabled={busy} title="刷新收件箱" aria-label="刷新收件箱"
          onClick={() => { setError(""); setRefresh((value) => value + 1); }}><RefreshCw /></button>
      </div>
      <ParseWarnings issues={issues} />
      {inbox.length === 0 ? <p className="wl-empty-small">AI 写入的待确认草稿和手动保存的原文会出现在这里。</p> :
        <ul className="wl-inbox-list">{inbox.map((capture) => <li key={capture.id}>
          <button type="button" className="wl-inbox-item" disabled={busy || active?.id === capture.id}
            onClick={() => openCapture(capture)}>
            <span><time dateTime={capture.date}>{capture.date}</time>{capture.plan ? " · 待继续确认" : capture.drafts ? " · 待确认草稿" : ""}</span>
            <strong>{capture.text}</strong>
          </button>
        </li>)}</ul>}
    </aside>
  </div>;
}
