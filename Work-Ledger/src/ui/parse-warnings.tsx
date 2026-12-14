import type { ParseIssue } from "../records";

export function ParseWarnings({ issues }: { issues: ParseIssue[] }) {
  if (!issues.length) return null;
  return <div className="wl-feedback wl-error wl-parse-warnings" role="status">
    <strong>已跳过 {issues.length} 个格式有误的区块</strong>
    <ul>{issues.map(({ path, line, message }) => <li key={`${path}:${line}`}>
      <span>{path} 第 {line} 行</span> · {message}
    </li>)}</ul>
  </div>;
}
