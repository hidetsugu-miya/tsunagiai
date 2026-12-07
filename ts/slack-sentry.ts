// S-30: only the values of Sentry's own buttons are sent.
import type { SentryAssignee } from "./bindings/SentryAssignee";
import type { SentryAssignees } from "./bindings/SentryAssignees";
import type { SentryButton } from "./bindings/SentryButton";
import type { SentryIssue } from "./bindings/SentryIssue";
import { tag } from "./dom.js";
import { invoke } from "./ipc.js";
import { toast } from "./toast.js";

interface Choice {
  label: string;
  value: string;
}

const DIALOGS: Record<string, { title: string; name: string; choices: Choice[] }> = {
  resolve_dialog: {
    title: "Resolve Issue",
    name: "Resolve",
    choices: [
      { label: "Immediately", value: "resolved" },
      { label: "In the next release", value: "resolved:inNextRelease" },
      { label: "In the current release", value: "resolved:inCurrentRelease" },
    ],
  },
  archive_dialog: {
    title: "Archive Issue",
    name: "Archive",
    choices: [
      { label: "Until escalating", value: "ignored:archived_until_escalating" },
      { label: "Until 10 events", value: "ignored:archived_until_condition_met:10" },
      { label: "Until 100 events", value: "ignored:archived_until_condition_met:100" },
      { label: "Until 1000 events", value: "ignored:archived_until_condition_met:1000" },
      { label: "Forever", value: "ignored:archived_forever" },
    ],
  },
};

function openDialog(kind: { title: string; name: string; choices: Choice[] }, anchor: HTMLElement, send: (value: string) => void) {
  const select = tag("select", "sentry-select");
  select.setAttribute("aria-label", kind.name);
  for (const c of kind.choices) select.append(new Option(c.label, c.value));
  const row = tag("label", "sentry-row");
  row.append(tag("span", "", kind.name), select);
  const cancel = tag("button", "text-btn", "キャンセル");
  cancel.type = "button";
  const go = tag("button", "text-btn primary", kind.name);
  go.type = "button";
  const foot = tag("div", "sentry-foot");
  foot.append(cancel, go);
  const dialog = tag("div", "sentry-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", kind.title);
  dialog.append(tag("h2", "", kind.title), row, foot);
  const scrim = tag("div", "scrim sentry-scrim");
  scrim.append(dialog);

  const behind = [...document.querySelectorAll<HTMLElement>("#orca-list, #content, #orca-footer")];
  const close = () => {
    scrim.remove();
    for (const el of behind) el.inert = false;
    document.removeEventListener("keydown", onKey);
    anchor.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  cancel.onclick = close;
  scrim.onpointerdown = (e) => {
    if (e.target !== scrim) return;
    e.preventDefault();
    close();
  };
  go.onclick = () => {
    const value = select.value;
    close();
    send(value);
  };
  for (const el of behind) el.inert = true;
  document.addEventListener("keydown", onKey);
  document.body.append(scrim);
  select.focus();
}

let closeAssignees: (() => void) | null = null;

function openAssignees(anchor: HTMLElement, list: SentryAssignees, choose: (assignee: SentryAssignee) => void) {
  closeAssignees?.();
  const search = tag("input", "sentry-search");
  search.type = "text";
  search.placeholder = "検索";
  search.setAttribute("aria-label", "検索");
  const options = tag("div", "sentry-opts");
  const pop = tag("div", "pop sentry-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "担当者");
  pop.append(search, options);
  const close = () => {
    pop.remove();
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("keydown", onKey);
    anchor.setAttribute("aria-expanded", "false");
    closeAssignees = null;
  };
  const onPress = (e: PointerEvent) => {
    if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    close();
    anchor.focus();
  };
  const render = () => {
    const needle = search.value.trim().toLowerCase();
    options.replaceChildren();
    for (const [title, items] of [["Teams", list.teams], ["Members", list.members]] as const) {
      const shown = items.filter((a) => a.name.toLowerCase().includes(needle));
      if (!shown.length) continue;
      options.append(tag("div", "sentry-group", title));
      for (const a of shown) {
        const option = tag("button", "sentry-opt", a.name);
        option.type = "button";
        option.onclick = () => {
          close();
          choose(a);
        };
        options.append(option);
      }
    }
  };
  search.oninput = render;
  render();
  closeAssignees = close;
  anchor.setAttribute("aria-expanded", "true");
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8))}px`;
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onKey);
  search.focus();
}

export function sentryNode(issue: SentryIssue, teamId: string, done: () => void) {
  const row = tag("div", "st-acts st-sentry");
  const buttons: HTMLButtonElement[] = [];
  const act = async (text: string, call: () => Promise<unknown>) => {
    for (const b of buttons) b.disabled = true;
    try {
      await call();
    } catch (e) {
      for (const b of buttons) b.disabled = false;
      toast(`Sentry に送れませんでした: ${e}`);
      return;
    }
    toast(`Sentry に送りました: ${text}`);
    done();
  };
  const send = (text: string, value: string) => act(text, () => invoke("sentry_set_status", { teamId, org: issue.org, issueId: issue.issueId, value }));
  const buttonNode = (b: SentryButton) => {
    const node = tag("button", "text-btn", b.text);
    node.type = "button";
    const dialog = DIALOGS[b.value];
    node.onclick = () => (dialog ? openDialog(dialog, node, (value) => send(b.text, value)) : send(b.text, b.value));
    return node;
  };
  const assignNode = (label: string) => {
    const node = tag("button", "text-btn sentry-assign", label);
    node.type = "button";
    node.setAttribute("aria-haspopup", "dialog");
    node.setAttribute("aria-expanded", "false");
    node.onclick = async () => {
      if (closeAssignees) return closeAssignees();
      for (const b of buttons) b.disabled = true;
      let list: SentryAssignees;
      try {
        list = await invoke("sentry_assignees", { teamId, org: issue.org, issueId: issue.issueId });
      } catch (e) {
        toast(`Sentry から読めませんでした: ${e}`);
        return;
      } finally {
        for (const b of buttons) b.disabled = false;
      }
      openAssignees(node, list, (a) => void act(`担当者 ${a.name}`, () => invoke("sentry_assign", { teamId, org: issue.org, issueId: issue.issueId, assignee: a.value })));
    };
    return node;
  };
  buttons.push(...issue.buttons.map(buttonNode));
  if (issue.assign) buttons.push(assignNode(issue.assign));
  row.append(...buttons);
  return row;
}
