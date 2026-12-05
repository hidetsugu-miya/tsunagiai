import type { Recipient } from "./bindings/Recipient";
import { $, composing, tag } from "./dom.js";
import { CLOSE_SVG } from "./icons.js";

export type Kind = "to" | "cc" | "bcc";
const KINDS: Kind[] = ["to", "cc", "bcc"];

export interface RecipientsSnapshot {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  openCc: boolean;
  openBcc: boolean;
  inputTo: string;
  inputCc: string;
  inputBcc: string;
}

// The addresses of a text: each one ends at a comma, a semicolon or a line break that is not inside double quotes or angle brackets (`"Doe, John" <john@example.com>` is one), and blank ones are left out.
function addressesOf(text: string) {
  const found: string[] = [];
  let current = "";
  let quoted = false;
  let angled = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "<") angled = true;
    else if (!quoted && c === ">") angled = false;
    if (!quoted && !angled && (c === "," || c === ";" || c === "\n")) {
      found.push(current);
      current = "";
    } else current += c;
  }
  found.push(current);
  return found.map((a) => a.trim()).filter(Boolean);
}

export function recipientRows(prefix: string) {
  const people: Record<Kind, Recipient[]> = { to: [], cc: [], bcc: [] };
  // The label of each address that a chip showed (the name of the person), kept so that a write that replaced the chips can be taken back with the same labels.
  const labels = new Map<string, string>();
  const opened = { cc: false, bcc: false };
  const input = (kind: Kind) => $<HTMLInputElement>(`${prefix}-${kind}-input`);

  function drawChips(kind: Kind) {
    const field = $(`${prefix}-${kind}-field`);
    for (const chip of field.querySelectorAll(".mail-reply-chip")) chip.remove();
    for (const [i, p] of people[kind].entries()) {
      const chip = tag("span", "mail-reply-chip");
      chip.title = p.mailbox;
      const remove = tag("button", "icon-btn mail-reply-chip-x");
      remove.type = "button";
      remove.setAttribute("aria-label", `${p.label} を外す`);
      remove.innerHTML = CLOSE_SVG;
      remove.onclick = () => {
        people[kind].splice(i, 1);
        drawChips(kind);
      };
      chip.append(tag("span", "", p.label), remove);
      field.insertBefore(chip, input(kind));
    }
  }

  function syncRows() {
    for (const kind of ["cc", "bcc"] as const) {
      if (people[kind].length) opened[kind] = true;
      $(`${prefix}-${kind}-row`).hidden = !opened[kind];
      $(`${prefix}-${kind}-open`).hidden = opened[kind];
    }
  }

  function commit(kind: Kind) {
    const field = input(kind);
    const text = field.value.replace(/[,;]+$/, "").trim();
    field.value = "";
    if (!text) return;
    people[kind].push({ label: text, mailbox: text });
    drawChips(kind);
  }

  function fill(to: Recipient[], cc: Recipient[]) {
    for (const p of [...to, ...cc]) labels.set(p.mailbox, p.label);
    people.to = [...to];
    people.cc = [...cc];
    for (const kind of KINDS) drawChips(kind);
    syncRows();
  }

  return {
    fill,
    // An address that a chip showed keeps its label (so the way back of a write finds the chips as they were). The address typed in the field stays.
    set(kind: Kind, text: string) {
      people[kind] = addressesOf(text).map((a) => ({ label: labels.get(a) ?? a, mailbox: a }));
      drawChips(kind);
      syncRows();
    },
    reset(to: Recipient[], cc: Recipient[]) {
      people.bcc = [];
      opened.cc = opened.bcc = false;
      for (const kind of KINDS) input(kind).value = "";
      fill(to, cc);
    },
    snapshot(): RecipientsSnapshot {
      return {
        to: people.to.map((p) => ({ ...p })),
        cc: people.cc.map((p) => ({ ...p })),
        bcc: people.bcc.map((p) => ({ ...p })),
        openCc: opened.cc,
        openBcc: opened.bcc,
        inputTo: input("to").value,
        inputCc: input("cc").value,
        inputBcc: input("bcc").value,
      };
    },
    restore(snap: RecipientsSnapshot) {
      for (const p of [...snap.to, ...snap.cc, ...snap.bcc]) labels.set(p.mailbox, p.label);
      people.to = snap.to.map((p) => ({ ...p }));
      people.cc = snap.cc.map((p) => ({ ...p }));
      people.bcc = snap.bcc.map((p) => ({ ...p }));
      opened.cc = snap.openCc;
      opened.bcc = snap.openBcc;
      input("to").value = snap.inputTo;
      input("cc").value = snap.inputCc;
      input("bcc").value = snap.inputBcc;
      for (const kind of KINDS) drawChips(kind);
      syncRows();
    },
    commitAll() {
      for (const kind of KINDS) commit(kind);
    },
    mailboxes: (kind: Kind) => people[kind].map((p) => p.mailbox),
    init() {
      for (const kind of KINDS) {
        const field = input(kind);
        field.onkeydown = (e) => {
          if (e.key === "Enter" && !composing(e)) {
            e.preventDefault();
            commit(kind);
          }
        };
        // A comma ends the address whichever way it came into the field (typed, pasted or inserted by an input method), so it is read from the text, not from the key.
        field.oninput = (e) => {
          if (!(e as InputEvent).isComposing && field.value.endsWith(",")) commit(kind);
        };
        field.onblur = () => commit(kind);
      }
      for (const kind of ["cc", "bcc"] as const) {
        $(`${prefix}-${kind}-open`).onclick = () => {
          opened[kind] = true;
          syncRows();
          input(kind).focus();
        };
      }
    },
  };
}
