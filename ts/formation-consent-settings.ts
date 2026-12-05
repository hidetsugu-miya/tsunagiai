import type { FormationConsent } from "./bindings/FormationConsent";
import { $, tag } from "./dom.js";
import { ensureConsent } from "./formation-consent.js";
import { code, hintPopup, toggleHint } from "./hint.js";
import { invoke } from "./ipc.js";
import { openMenu } from "./menu.js";
import { itemRow } from "./settings.js";
import { logError, showFailure } from "./error-card.js";

// A revocation takes a while, as it stops the server on the PC.
let consents: FormationConsent[] = [];
const revoking = new Set<string>();
const mailSaving = new Set<string>();
// Only the latest read may draw.
let readSeq = 0;
let adding = false;

async function toggleMail(c: FormationConsent) {
  const environment = c.environment;
  if (mailSaving.has(environment)) return;
  const prev = c.mail;
  mailSaving.add(environment);
  c.mail = !prev;
  draw();
  try {
    consents = await invoke("formation_mail_set", { environment, enabled: !prev });
  } catch (e) {
    const now = consents.find((x) => x.environment === environment);
    if (now) now.mail = prev;
    showFailure("formation-consent-settings", e);
  }
  mailSaving.delete(environment);
  draw();
  $("formation-consent-items")
    .querySelector<HTMLButtonElement>(`button.switch[data-formation-mail="${CSS.escape(environment)}"]`)
    ?.focus();
}

function row(c: FormationConsent) {
  const mail = tag("button", "switch");
  mail.type = "button";
  mail.setAttribute("role", "switch");
  mail.setAttribute("aria-checked", String(c.mail));
  mail.setAttribute("aria-label", `${c.environment} にメールを読ませる`);
  mail.dataset.formationMail = c.environment;
  mail.disabled = mailSaving.has(c.environment);
  mail.onclick = () => void toggleMail(c);
  const revoke = tag("button", "text-btn", "取り消す");
  revoke.type = "button";
  revoke.setAttribute("aria-label", `${c.environment} の同意を取り消す`);
  revoke.disabled = revoking.has(c.environment);
  revoke.onclick = async () => {
    if (revoking.has(c.environment)) return;
    revoking.add(c.environment);
    draw();
    try {
      consents = await invoke("formation_consent_revoke", { environment: c.environment });
    } catch (e) {
      showFailure("formation-consent-settings", e);
    }
    revoking.delete(c.environment);
    draw();
  };
  return itemRow({ name: c.environment, meta: `tsunagiai-mcp ${c.version}`, status: ["ok", "置き済み"], actions: [tag("span", "formation-mail-label", "メールを読ませる"), mail, revoke] });
}

function draw() {
  $("formation-consent-items").replaceChildren(...(consents.length ? consents.map(row) : [tag("div", "card-empty", "サーバーを置いた PC はありません")]));
}

export function showConsentCard() {
  const seq = ++readSeq;
  const add = document.getElementById("formation-consent-add") as HTMLButtonElement | null;
  if (add !== null && !adding) add.disabled = false;
  return invoke("formation_consents").then(
    (list) => {
      if (seq !== readSeq) return;
      consents = list;
      draw();
    },
    (e) => logError("formation-consent-settings", e),
  );
}

async function consent(anchor: HTMLButtonElement, environment: string) {
  adding = anchor.disabled = true;
  try {
    if (await ensureConsent(anchor, environment)) await showConsentCard();
  } finally {
    adding = anchor.disabled = false;
  }
}

async function chooseEnvironment(anchor: HTMLButtonElement) {
  if (adding) return;
  adding = anchor.disabled = true;
  let candidates: string[] | null = null;
  try {
    const view = await invoke("orca_destination", { environment: null, force: true });
    if (view.state === "failed") showFailure("formation-consent-settings", view.message);
    else candidates = view.environments.filter((name) => !consents.some((c) => c.environment === name));
  } catch (e) {
    showFailure("formation-consent-settings", e);
  }
  adding = false;
  anchor.disabled = candidates?.length === 0;
  if (!candidates?.length) return;
  openMenu(
    anchor,
    candidates.map((name) => ({ label: name, color: "var(--accent)", current: false, pick: () => void consent(anchor, name) })),
  );
}

export function initConsentCard() {
  draw();
  const add = tag("button", "text-btn", "追加");
  add.id = "formation-consent-add";
  add.type = "button";
  add.setAttribute("aria-label", "サーバーを置く PC を追加");
  add.onclick = () => void chooseEnvironment(add);
  $("formation-consent-help").before(add);
  $("formation-consent-help").onclick = (e) =>
    toggleHint(
      e.currentTarget as Element,
      hintPopup(
        "サーバーを置いた PC",
        [
          ["保存した環境の PC に同意を取ったうえで、その PC のつなぎAIの設定フォルダの ", code("remote/"), " に、このアプリと同じ版の ", code("tsunagiai-mcp"), " を置いて、サーバーとして動かします"],
          ["「追加」は、保存した環境のうち、まだ同意していない PC を選びます。選ぶと、サーバーを置いてよいかを確かめる画面が開き、同意するとその PC に置きます"],
          ["「取り消す」は、その PC のサーバーを止めて、置いたプログラムを消し、同意をなくします"],
          ["「メールを読ませる」は、その PC のサーバーに、このアプリでメールを読むことを許すスイッチです。初めはオフです"],
          ["Orca から環境が消えているときは、その PC には何もせず、同意だけをなくします"],
        ],
        "プログラムは GitHub Release から取り、つなぎAIと同じ署名のものだけを置きます",
      ),
    );
}
