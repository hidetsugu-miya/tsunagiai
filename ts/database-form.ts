// The built-in tools of Claude Code stay on in the pane, because the screen runs `aws` (A-36).
// The modal reads nothing itself, so it has no timer to stop: the screen's own read of the list tells it (`syncDatabaseForm`).
import type { DatabaseProfile } from "./bindings/DatabaseProfile";
import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import { isDatabaseTerminalOpen, toggleDatabaseTerminal } from "./database-terminal.js";
import { $, composing, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { closeHint } from "./hint.js";
import { CLOSE_SVG, TERMINAL_SVG } from "./icons.js";
import { closeMenu } from "./menu.js";

let opened: { opener: HTMLElement | null; sync: ((profiles: DatabaseProfileView[]) => void) | null } | null = null;

export function closeDatabaseForm() {
  if (!opened) return;
  const { opener } = opened;
  opened = null;
  const edit = $("database-edit");
  edit.replaceChildren();
  edit.classList.remove("scrim", "database-edit-scrim");
  edit.onpointerdown = null;
  edit.hidden = true;
  if (opener?.isConnected) opener.focus();
}

function input(id: string, name: string, value: string, type = "text") {
  const node = tag("input");
  node.id = id;
  node.type = type;
  node.name = name;
  node.value = value;
  node.autocomplete = "off";
  node.spellcheck = false;
  return node;
}

// Several lines of code, so a text area.
function area(id: string, name: string, value: string) {
  const node = tag("textarea", "database-script-text");
  node.id = id;
  node.name = name;
  node.value = value;
  node.rows = 6;
  node.spellcheck = false;
  return node;
}

function fieldRow(labelText: string, forId: string, control: Node, top = false) {
  const row = tag("div", top ? "database-field database-field-top" : "database-field");
  const label = tag("label", "database-label", labelText);
  label.htmlFor = forId;
  row.append(label, control);
  return row;
}

// Anything else is 0, which Rust refuses with its own words.
const portOf = (text: string) => {
  const n = Number.parseInt(text, 10);
  return Number.isNaN(n) ? 0 : n;
};

export function syncDatabaseForm(profiles: DatabaseProfileView[]) {
  opened?.sync?.(profiles);
}

// `initial` is the connection to edit, or null for a new one. `save` answers true when it is saved, false when nothing was saved and the modal stays (the owner has not agreed to a confirmation that it opened yet), and throws what the user is told when it cannot save. `test` answers the version of the server, and throws what the user is told when it cannot log in.
export function openDatabaseForm(
  initial: DatabaseProfileView | null,
  save: (profile: DatabaseProfile, password: string) => Promise<boolean>,
  test: (profile: DatabaseProfile, password: string) => Promise<string>,
) {
  closeDatabaseForm();
  closeHint();
  closeMenu();
  const title = initial ? "接続を編集" : "接続を追加";
  const name = input("database-field-name", "name", initial?.name ?? "");
  const dbHost = input("database-field-host", "dbHost", initial?.dbHost ?? "");
  const dbPort = input("database-field-port", "dbPort", String(initial?.dbPort || 3306), "number");
  const username = input("database-field-username", "username", initial?.username ?? "");
  const password = input("database-field-password", "password", "", "password");
  const script = area("database-field-script", "script", initial?.script ?? "");

  const saved = initial?.passwordSaved ? tag("span", "status ok", "保存済み") : undefined;

  const byHand = new Set<string>();
  const handled: [string, HTMLInputElement | HTMLTextAreaElement][] = [["name", name], ["username", username], ["dbHost", dbHost], ["dbPort", dbPort], ["script", script]];
  for (const [key, control] of handled) control.addEventListener("input", () => byHand.add(key));

  const typed = (): DatabaseProfile => ({
    id: initial?.id ?? "",
    name: name.value,
    username: username.value,
    script: script.value,
    dbHost: dbHost.value,
    dbPort: portOf(dbPort.value),
  });

  const result = tag("span", "database-test status ok");
  result.id = "database-test-result";
  result.setAttribute("role", "status");
  result.hidden = true;
  const submit = tag("button", "text-btn primary", "保存");
  submit.type = "submit";
  const probe = tag("button", "text-btn", "接続をテスト");
  probe.type = "button";
  probe.onclick = async () => {
    result.hidden = true;
    probe.disabled = true;
    let version: string | null = null;
    try {
      version = await test(typed(), password.value);
    } catch (x) {
      showFailure("database", x);
    }
    // The modal may have been closed while the test was on its way.
    if (!form.isConnected) return;
    if (version !== null) {
      result.textContent = `MySQL ${version}`;
      result.hidden = false;
    }
    probe.disabled = false;
  };
  const cancel = tag("button", "text-btn", "キャンセル");
  cancel.type = "button";
  cancel.onclick = closeDatabaseForm;

  // The window of the database tab (A-57) has no terminal pane to open.
  const terminal = document.getElementById("database-terminal-toggle") === null ? null : tag("button", "icon-btn");
  if (terminal !== null) {
    terminal.type = "button";
    terminal.id = "database-edit-terminal";
    terminal.setAttribute("aria-label", "ターミナル");
    terminal.setAttribute("aria-pressed", String(isDatabaseTerminalOpen()));
    terminal.innerHTML = TERMINAL_SVG;
    terminal.onclick = toggleDatabaseTerminal;
  }

  const close = tag("button", "icon-btn database-edit-close");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.onclick = closeDatabaseForm;

  const head = tag("header", "database-edit-head");
  head.append(tag("h1", "", title), ...(terminal === null ? [] : [terminal]), close);
  const actions = tag("div", "database-edit-actions");
  actions.append(cancel, submit);
  const foot = tag("div", "database-edit-foot");
  foot.append(probe, result, actions);

  const portLabel = tag("label", "database-label database-port-label", "ポート");
  portLabel.htmlFor = "database-field-port";
  const hostPort = tag("div", "database-host-port");
  hostPort.append(dbHost, portLabel, dbPort);

  const pwWrap = tag("div", "database-password-wrap");
  pwWrap.append(password);
  if (saved) pwWrap.append(saved);

  const body = tag("div", "database-edit-body");
  body.append(
    fieldRow("接続名", "database-field-name", name),
    fieldRow("ホスト", "database-field-host", hostPort),
    fieldRow("ユーザー名", "database-field-username", username),
    fieldRow("パスワード", "database-field-password", pwWrap),
    fieldRow("事前スクリプト", "database-field-script", script, true),
  );

  const form = tag("form", "database-form");
  form.id = "database-form";
  form.noValidate = true;
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-modal", "true");
  form.setAttribute("aria-label", title);
  form.append(head, body, foot);
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const saved = await save(typed(), password.value);
      if (!saved) submit.disabled = false;
      // Another edit may have taken the modal while the save was on its way.
      else if (form.isConnected) closeDatabaseForm();
    } catch (x) {
      showFailure("database", x);
      submit.disabled = false;
    }
  };
  form.onkeydown = (e) => {
    if (e.key === "Escape" && !composing(e)) closeDatabaseForm();
  };

  const mine: NonNullable<typeof opened> = { opener: document.activeElement as HTMLElement | null, sync: null };
  opened = mine;
  const edit = $("database-edit");
  edit.classList.add("scrim", "database-edit-scrim");
  edit.onpointerdown = (e) => {
    if (e.target !== edit) return;
    e.preventDefault();
    closeDatabaseForm();
  };
  edit.append(form);
  edit.hidden = false;
  name.focus();

  if (initial === null) return;
  const { id } = initial;
  mine.sync = (profiles) => {
    const next = profiles.find((p) => p.id === id);
    if (!next) return;
    const take = (key: string, control: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      if (!byHand.has(key) && control.value !== value) control.value = value;
    };
    take("name", name, next.name);
    take("username", username, next.username);
    take("dbHost", dbHost, next.dbHost);
    take("dbPort", dbPort, String(next.dbPort || 3306));
    take("script", script, next.script);
  };
}
