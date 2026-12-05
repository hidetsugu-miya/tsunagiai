// The card of the PCs in the Orca tab of the settings screen (A-33, #893): the saved environments that the owner agreed to put `tsunagiai-mcp` on (`formation_consents`), each with the button that takes the consent back (`formation_consent_revoke`).
// The switch of a row 「メールを読ませる」 (M-16) lets the PC read mail through the app (`formation_mail_set`); it is off until the owner turns it on.
// The button at the head of the card (#1926) is the one way to give a consent: it lists the saved environments that have none, and the pick opens the dialog of `ensureConsent`.
// A failure of the revocation, or of the read of the environments, shows its words where the other settings show a failure.
import type { FormationConsent } from "./bindings/FormationConsent";
import { $, tag } from "./dom.js";
import { ensureConsent } from "./formation-consent.js";
import { code, hintPopup, toggleHint } from "./hint.js";
import { invoke } from "./ipc.js";
import { openMenu } from "./menu.js";
import { itemRow } from "./settings.js";
import { logError, showFailure } from "./error-card.js";

// The consents as last read, and the PCs whose revocation is on its way (it stops the server there, which takes a while).
let consents: FormationConsent[] = [];
const revoking = new Set<string>();
// The PCs whose mail switch is being saved.
const mailSaving = new Set<string>();
// Only the latest read may draw.
let readSeq = 0;
// The read of the saved environments, or the dialog of a consent, is on its way: the add button is off meanwhile.
let adding = false;

// Turns the mail switch of a PC: the switch moves at once and goes back when the save fails.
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

// Reads the consents and draws them: each time the Orca tab is shown, and after a consent was given.
export function showConsentCard() {
  const seq = ++readSeq;
  // A button that was turned off for want of an environment to pick comes back when the tab is shown again (A-33); one that waits for a read or a dialog stays off until that ends.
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

// The consent of the PC of `environment`: the dialog (`ensureConsent`) under `anchor`, and the card drawn again when the owner agreed.
async function consent(anchor: HTMLButtonElement, environment: string) {
  adding = anchor.disabled = true;
  try {
    if (await ensureConsent(anchor, environment)) await showConsentCard();
  } finally {
    adding = anchor.disabled = false;
  }
}

// Reads the saved environments (this Mac's Orca, as the side pane of A-9 does) and opens the menu of those that have no consent. With none left the button is off until the tab is shown again; an Orca that is not there has none.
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
  // A failed read leaves the button on, to try again; a read with nothing to pick turns it off.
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
