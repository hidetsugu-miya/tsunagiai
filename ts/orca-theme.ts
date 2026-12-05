import type { Appearance } from "./bindings/Appearance";
import type { TerminalTheme } from "./bindings/TerminalTheme";
import type { ThemeSelection } from "./bindings/ThemeSelection";
import { $, tag } from "./dom.js";
import { code, hintPopup, toggleHint } from "./hint.js";
import { invoke } from "./ipc.js";
import { applyTerminalTheme } from "./orca-terminal.js";
import { logError, showFailure } from "./error-card.js";

type Slot = "light" | "dark";

const APPEARANCES: [Appearance, string][] = [
  ["system", "システムに合わせる"],
  ["light", "ライト"],
  ["dark", "ダーク"],
];

const SLOTS: [Slot, string, string][] = [
  ["light", "ライト", "ライトの外観で使うテーマ"],
  ["dark", "ダーク", "ダークの外観で使うテーマ"],
];

let themes: TerminalTheme[] = [];
let selection: ThemeSelection | null = null;
let saving = false;

const themeOf = (name: string) => themes.find((theme) => theme.name === name);

function swatch(theme: TerminalTheme) {
  const { colors } = theme;
  const box = tag("div", "theme-swatch");
  box.dataset.theme = theme.name;
  box.style.background = colors.background ?? "";
  box.style.color = colors.foreground ?? "";
  const dots = tag("span", "theme-dots");
  for (const { color } of colors.palette) {
    const dot = tag("i");
    dot.style.background = color;
    dots.append(dot);
  }
  box.append(tag("span", "", "Aa"), dots);
  return box;
}

function appearanceRow(chosen: Appearance) {
  const select = tag("select", "theme-select");
  select.id = "terminal-theme-appearance";
  select.setAttribute("aria-label", "ターミナルの外観");
  for (const [value, name] of APPEARANCES) select.append(new Option(name, value, false, value === chosen));
  select.disabled = saving;
  select.onchange = () => choose({ appearance: select.value as Appearance }, select.id);
  const who = tag("div", "who");
  who.append(tag("div", "item-name", "外観"), tag("div", "item-meta", "ターミナルが使うテーマ"));
  const item = tag("div", "item");
  item.append(who, select);
  return item;
}

function row(slot: Slot, label: string, when: string, chosen: string) {
  const select = tag("select", "theme-select");
  select.id = `terminal-theme-${slot}`;
  select.setAttribute("aria-label", `${label}のテーマ`);
  for (const { name } of themes) select.append(new Option(name, name, false, name === chosen));
  select.disabled = saving;
  select.onchange = () => choose({ [slot]: select.value }, select.id);
  const who = tag("div", "who");
  who.append(tag("div", "item-name", label), tag("div", "item-meta", when));
  const item = tag("div", "item");
  const theme = themeOf(chosen);
  item.append(...(theme ? [swatch(theme)] : []), who, select);
  return item;
}

function render() {
  $("terminal-theme-items").replaceChildren(...(selection === null ? [] : [appearanceRow(selection.appearance), ...SLOTS.map(([slot, label, when]) => row(slot, label, when, selection![slot]))]));
}

function applyChoice() {
  const light = selection && themeOf(selection.light)?.colors;
  const dark = selection && themeOf(selection.dark)?.colors;
  applyTerminalTheme(selection && light && dark ? { light, dark, appearance: selection.appearance } : null);
}

async function choose(change: Partial<ThemeSelection>, focusId: string) {
  if (saving || selection === null) return;
  saving = true;
  render();
  try {
    selection = await invoke("terminal_theme_set", { selection: { ...selection, ...change } });
    applyChoice();
  } catch (e) {
    showFailure("orca-theme", e);
  } finally {
    saving = false;
    render();
    $(focusId).focus();
  }
}

export function initOrcaTheme() {
  render();
  $("terminal-theme-help").onclick = (e) =>
    toggleHint(
      e.currentTarget as Element,
      hintPopup(
        "ターミナルの配色",
        [
          ["Orca 画面のターミナルの配色を、ライトとダークで別々に選びます"],
          ["「外観」が「システムに合わせる」のときは、システムの外観に合わせて切り替わります（Orca の外観の設定には合わせません）。「ライト」「ダーク」にすると、システムの外観に関係なく、そのテーマで描きます"],
          ["選べるのは Orca の組み込みのテーマです。色はつなぎAIが持っています"],
          ["初めての選択は、この Mac の Orca の設定（", code("terminalThemeLight"), "、", code("terminalThemeDark"), "）から取ります。読めたときの 1 回だけです。Orca で足したテーマや、組み込みにないテーマのときは、ライトは Builtin Tango Light、ダークは Ghostty Default Style Dark になります"],
        ],
        "Orca の設定は読むだけで、書き換えません",
      ),
    );
  invoke("terminal_themes").then(
    (read) => {
      themes = read.themes;
      selection = read.selection;
      applyChoice();
      render();
    },
    (e) => logError("orca-theme", e),
  );
}
