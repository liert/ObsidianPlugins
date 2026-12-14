import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { KeyboardEvent } from "react";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const dateLabel = new Intl.DateTimeFormat("zh-CN", { dateStyle: "full", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });

function calendarDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function formatDay(day: string): string {
  return dayLabel.format(calendarDate(day));
}

type CalendarProps = {
  month: string;
  selected: string;
  today: string;
  counts: ReadonlyMap<string, number>;
  loading: boolean;
  onSelect(day: string): void;
  onMonthChange(month: string): void;
  onRefresh(): void;
};

export function MonthCalendar({ month, selected, today, counts, loading, onSelect, onMonthChange, onRefresh }: CalendarProps) {
  const first = calendarDate(`${month}-01`);
  const end = calendarDate(`${month}-01`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const daysInMonth = end.getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7;
  const label = monthLabel.format(first);

  function moveMonth(step: number) {
    const next = new Date(first);
    next.setUTCMonth(next.getUTCMonth() + step);
    onMonthChange(next.toISOString().slice(0, 7));
  }

  function dayAt(day: number) {
    return `${month}-${String(day).padStart(2, "0")}`;
  }

  function moveDay(event: KeyboardEvent<HTMLDivElement>) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const change = step[event.key];
    if (change === undefined) return;
    const next = Number(selected.slice(-2)) + change;
    event.preventDefault();
    if (next < 1 || next > daysInMonth) return;
    const date = dayAt(next);
    onSelect(date);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)?.focus();
  }

  return <section className="wl-card wl-calendar" aria-label="工作记录日历">
    <div className="wl-calendar-head">
      <h2 aria-live="polite">{label}</h2>
      <div className="wl-calendar-actions">
        <button type="button" className="wl-quiet wl-icon-button" onClick={() => moveMonth(-1)}
          disabled={month === "0001-01"} aria-label="上个月" title="上个月"><ChevronLeft /></button>
        <button type="button" className="wl-quiet wl-icon-button" onClick={() => moveMonth(1)}
          disabled={month === "9999-12"} aria-label="下个月" title="下个月"><ChevronRight /></button>
        <button type="button" onClick={() => onMonthChange(today.slice(0, 7))}>今天</button>
        <button type="button" className="wl-quiet wl-icon-button" onClick={onRefresh}
          disabled={loading} aria-label="刷新工作记录" title="刷新工作记录"><RefreshCw /></button>
      </div>
    </div>
    <div className="wl-calendar-grid" role="group" aria-label={label} onKeyDown={moveDay}>
      {weekdays.map((day) => <span key={day} className="wl-weekday" aria-hidden="true">{day}</span>)}
      {Array.from({ length: daysInMonth }, (_, index) => {
        const day = index + 1;
        const date = dayAt(day);
        const count = counts.get(date) ?? 0;
        return <button type="button" className="wl-calendar-day" key={date} data-date={date}
          style={day === 1 ? { gridColumnStart: offset + 1 } : undefined}
          aria-label={`${dateLabel.format(calendarDate(date))}，${count} 条记录`}
          aria-current={date === today ? "date" : undefined} aria-pressed={date === selected}
          tabIndex={date === selected ? 0 : -1} onClick={() => onSelect(date)}>
          <span className="wl-day-number">{day}</span>
          {count > 0 && <span className="wl-calendar-dot" aria-hidden="true" />}
        </button>;
      })}
    </div>
  </section>;
}
