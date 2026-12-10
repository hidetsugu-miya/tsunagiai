import { FILE_SVG, MONITOR_SVG, PALETTE_SVG, SERVER_PC_SVG } from "../icons.js";
import { cardHeadHtml } from "./settings-shared.js";

export const settingsDevHtml = `      <div id="settings-panel-orca" role="tabpanel" aria-labelledby="settings-tab-orca" hidden>
      <section class="card">
        ${cardHeadHtml({ title: "ターミナルの配色", logo: { kind: "orca", content: PALETTE_SVG }, help: { id: "terminal-theme-help", label: "ターミナルの配色の説明" } })}
        <div id="terminal-theme-items"></div>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "エディタ", logo: { kind: "orca", content: FILE_SVG }, help: { id: "editor-help", label: "エディタの説明" } })}
        <div id="editor-items"></div>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "サーバーを置いた PC", logo: { kind: "orca", content: SERVER_PC_SVG }, help: { id: "formation-consent-help", label: "サーバーを置いた PC の説明" } })}
        <div id="formation-consent-items"></div>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "このマシンの Orca", logo: { kind: "orca", content: MONITOR_SVG }, help: { id: "orca-pairing-help", label: "このマシンの Orca の説明" } })}
        <div id="orca-pairing-items"></div>
        <form id="orca-pairing-form" class="card-add">
          <input id="orca-pairing-link" type="password" aria-label="ペアリングリンク" placeholder="ペアリングリンク" autocomplete="off" spellcheck="false">
          <button id="orca-pairing-save" class="text-btn primary">保存</button>
        </form>
      </section>
      </div>`;
