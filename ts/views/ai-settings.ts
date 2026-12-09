import { AGENT_SVG, CLAUDE_SVG, CLOSE_SVG, HELP_SVG, RELOAD_SVG } from "../icons.js";

export const aiSettingsHtml = `    <aside id="ai-settings-pane" aria-label="AI 設定" hidden>
      <header id="ai-settings-head">
        <h2>AI 設定</h2>
        <button id="ai-settings-pane-close" class="icon-btn" type="button" aria-label="閉じる">${CLOSE_SVG}</button>
      </header>
      <div id="ai-settings-tabs" role="tablist" aria-label="AI 設定の項目">
        <button id="ai-settings-tab-usage" class="ai-dtab" type="button" role="tab" aria-controls="ai-settings-panel-usage" aria-selected="true">使用量</button>
        <button id="ai-settings-tab-claude" class="ai-dtab" type="button" role="tab" aria-controls="settings-panel-claude" aria-selected="false" tabindex="-1">Claude</button>
        <button id="ai-settings-tab-antigravity" class="ai-dtab" type="button" role="tab" aria-controls="settings-panel-antigravity" aria-selected="false" tabindex="-1">Antigravity</button>
      </div>
      <div id="ai-settings-body">
        <div id="ai-settings-panel-usage" role="tabpanel" aria-labelledby="ai-settings-tab-usage">
          <section class="card">
            <div class="card-head">
              <h2>週間予算の配分</h2>
              <button id="ai-usage-reset-defaults" class="text-btn" type="button">初期値に戻す</button>
            </div>
            <div class="ai-alloc-wrap">
              <div id="ai-alloc-track" class="ai-alloc-track">
                <div id="ai-alloc-seg-mid" class="ai-alloc-seg ai-alloc-seg-mid"></div>
                <div id="ai-alloc-seg-edge" class="ai-alloc-seg ai-alloc-seg-edge"></div>
                <div id="ai-alloc-seg-res" class="ai-alloc-seg ai-alloc-seg-res"></div>
                <button id="ai-alloc-thumb-left" class="ai-alloc-thumb" data-handle="left" type="button" role="slider" aria-label="通常日の 1 日配分" aria-valuemin="1" aria-valuemax="16" aria-valuenow="10"></button>
                <button id="ai-alloc-thumb-right" class="ai-alloc-thumb" data-handle="right" type="button" role="slider" aria-label="予備枠" aria-valuemin="0" aria-valuemax="50" aria-valuenow="16"></button>
              </div>
              <div id="ai-alloc-legend" class="ai-alloc-legend"></div>
            </div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-daily">通常日の 1 日配分</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-daily" class="ai-num-in" type="number" min="1" max="16" step="1"><span class="ai-unit">%</span></div>
            </div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-reserve">予備枠</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-reserve" class="ai-num-in" type="number" min="0" max="50" step="1"><span class="ai-unit">%</span></div>
            </div>
            <div class="item">
              <div class="who"><div class="item-name">リセット前後日の合計</div></div>
              <div class="ai-set-ctrl"><b id="ai-set-edge">24%</b></div>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h2>色・警告のしきい値</h2></div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-today-low">Today の残り少なめ</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-today-low" class="ai-num-in" type="number" min="5" max="90" step="1"><span class="ai-unit">%</span></div>
            </div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-reserve-out">Budget の残り危険</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-reserve-out" class="ai-num-in" type="number" min="1" max="30" step="1"><span class="ai-unit">%</span></div>
            </div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-hot">Week / 5hour の警告</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-hot" class="ai-num-in" type="number" min="50" max="100" step="1"><span class="ai-unit">%</span></div>
            </div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-step">5hour ペース基準</label></div>
              <div class="ai-set-ctrl"><input id="ai-set-step" class="ai-num-in" type="number" min="5" max="20" step="1"><span class="ai-unit">%</span></div>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h2>定期取得</h2></div>
            <div class="item">
              <div class="who"><label class="item-name" for="ai-set-interval">取得間隔</label></div>
              <div class="ai-set-ctrl">
                <select id="ai-set-interval" class="ai-sel-in">
                  <option value="60">1 分</option>
                  <option value="180">3 分</option>
                  <option value="300">5 分</option>
                  <option value="600">10 分</option>
                </select>
              </div>
            </div>
            <div id="ai-usage-launchd-list"></div>
          </section>
        </div>
        <div id="settings-panel-claude" role="tabpanel" aria-labelledby="ai-settings-tab-claude" hidden>
          <section class="card">
            <div class="card-head">
              <h2><span class="logo claude">${CLAUDE_SVG}</span>Claude</h2>
              <button id="claude-recheck" class="icon-btn" aria-label="状態を確かめ直す">${RELOAD_SVG}</button>
              <button id="claude-help" class="icon-btn" data-hint aria-label="Claude の設定方法" aria-expanded="false">${HELP_SVG}</button>
            </div>
            <div id="claude-items" role="radiogroup" aria-label="接続方式"></div>
            <form id="claude-key" class="card-add" hidden>
              <input id="claude-key-input" type="password" autocomplete="off" aria-label="API キー" placeholder="API キー">
              <button class="text-btn primary">確認して保存</button>
            </form>
          </section>
          <section class="card">
            <div class="card-head"><h2>モデルと effort</h2></div>
            <div id="claude-models"></div>
          </section>
          <section class="card">
            <div class="card-head"><h2>プロンプト</h2></div>
            <div id="claude-prompt"></div>
          </section>
        </div>
        <div id="settings-panel-antigravity" role="tabpanel" aria-labelledby="ai-settings-tab-antigravity" hidden>
          <section class="card">
            <div class="card-head">
              <h2><span class="logo antigravity">${AGENT_SVG}</span>Antigravity の接続</h2>
              <button id="antigravity-recheck" type="button" class="text-btn">確認する</button>
              <button id="antigravity-help" type="button" class="icon-btn" data-hint aria-label="Antigravity の設定方法" aria-expanded="false">${HELP_SVG}</button>
            </div>
            <div id="antigravity-items"></div>
          </section>
        </div>
      </div>
    </aside>`;
