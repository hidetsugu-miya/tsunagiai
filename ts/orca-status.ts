// Apart from the Orca screen: the window of a tab (A-46, `ts/popout.ts`) draws these in its header and does not load the screen.
import type { OrcaStatus } from "./bindings/OrcaStatus";
import type { PopoutFeatureKind } from "./bindings/PopoutFeatureKind";
import { tag } from "./dom.js";
import { ACTIVITY_SVG, ASK_SVG, BOT_SVG, CALENDAR_SVG, DATABASE_SVG, DEFINITION_SVG, DIFF_SVG, FILE_SVG, INBOX_SVG, LOCK_SVG, MAIL_SVG, SLACK_SVG, TASK_SVG, TICKET_SVG, TODO_SVG } from "./icons.js";

export const STATUS_LABELS: Record<OrcaStatus, string> = { question: "入力待ち", failed: "失敗", working: "作業中", monitoring: "監視中", interrupted: "中断", done: "完了", idle: "動いていない" };

export interface StatusCounts {
  working: number;
  question: number;
  failed: number;
  stopped: number;
}

export function countStatuses(statuses: readonly OrcaStatus[]): StatusCounts {
  const counts: StatusCounts = { working: 0, question: 0, failed: 0, stopped: 0 };
  for (const s of statuses) {
    if (s === "working" || s === "monitoring") counts.working++;
    else if (s === "question") counts.question++;
    else if (s === "failed") counts.failed++;
    else counts.stopped++;
  }
  return counts;
}

export function statusCountBadges(counts: StatusCounts, className: string): HTMLElement | null {
  const entries: readonly [string, number, () => HTMLElement][] = [
    ["working", counts.working, () => statusIcon("working")],
    ["question", counts.question, () => statusIcon("question")],
    ["failed", counts.failed, () => statusIcon("failed")],
    ["stopped", counts.stopped, () => statusIcon("done", "停止中")],
  ];
  const active = entries.filter(([, n]) => n > 0);
  if (active.length === 0) return null;
  const wrap = tag("span", className);
  for (const [kind, n, makeIcon] of active) {
    const part = tag("span", "orca-status-count", String(n));
    part.dataset.kind = kind;
    part.prepend(makeIcon());
    wrap.append(part);
  }
  return wrap;
}

export function fileIcon() {
  const icon = tag("span", "orca-ic orca-file-tab-ic");
  icon.innerHTML = FILE_SVG;
  return icon;
}

const documentIcon = (svg: string) => {
  const icon = tag("span", "orca-ic orca-file-tab-ic");
  icon.innerHTML = svg;
  return icon;
};
export const diffIcon = () => documentIcon(DIFF_SVG);
export const definitionIcon = () => documentIcon(DEFINITION_SVG);
export const databaseIcon = () => documentIcon(DATABASE_SVG);
export const botChatIcon = () => documentIcon(BOT_SVG);
export const todoIcon = () => documentIcon(TODO_SVG);
export const mailIcon = () => documentIcon(MAIL_SVG);

const FEATURE_ICONS: Record<PopoutFeatureKind, string> = {
  mail: INBOX_SVG,
  calendar: CALENDAR_SVG,
  todo: TASK_SVG,
  slack: SLACK_SVG,
  database: DATABASE_SVG,
  jira: TICKET_SVG,
};

export const featureIcon = (kind: PopoutFeatureKind) => documentIcon(FEATURE_ICONS[kind]);

export function lockIcon() {
  const icon = tag("span", "orca-ic orca-file-tab-ic");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", "読み取り専用");
  icon.innerHTML = LOCK_SVG;
  return icon;
}

export function statusIcon(status: OrcaStatus, label = STATUS_LABELS[status]) {
  const icon = tag("span", "orca-ic");
  icon.dataset.status = status;
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", label);
  if (status === "question") icon.innerHTML = ASK_SVG;
  else if (status === "monitoring") icon.innerHTML = ACTIVITY_SVG;
  else icon.append(tag("span", `orca-mark ${status}`));
  return icon;
}
