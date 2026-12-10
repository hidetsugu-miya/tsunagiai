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

export function addressChips(field: () => HTMLElement, input: () => HTMLInputElement, initial: Recipient[] = []) {
  let items = initial.map((p) => ({ ...p }));

  function draw() {
    const container = field();
    const el = input();
    for (const chip of container.querySelectorAll(".mail-reply-chip")) chip.remove();
    for (const [i, p] of items.entries()) {
      const chip = tag("span", "mail-reply-chip");
      chip.title = p.mailbox;
      const remove = tag("button", "icon-btn mail-reply-chip-x");
      remove.type = "button";
      remove.setAttribute("aria-label", `${p.label} を外す`);
      remove.innerHTML = CLOSE_SVG;
      remove.onclick = () => {
        items.splice(i, 1);
        draw();
      };
      chip.append(tag("span", "", p.label), remove);
      container.insertBefore(chip, el);
    }
  }

  function commit() {
    const el = input();
    const text = el.value.replace(/[,;]+$/, "").trim();
    el.value = "";
    if (!text || items.some((p) => p.mailbox.toLowerCase() === text.toLowerCase())) return;
    items.push({ label: text, mailbox: text });
    draw();
  }

  function bind() {
    const el = input();
    el.onkeydown = (e) => {
      if (e.key === "Enter" && !composing(e)) {
        e.preventDefault();
        commit();
      }
    };
    // A comma ends the address whichever way it came into the field (typed, pasted or inserted by an input method), so it is read from the text, not from the key.
    el.oninput = (e) => {
      if (!(e as InputEvent).isComposing && el.value.endsWith(",")) commit();
    };
    el.onblur = commit;
  }

  return {
    draw,
    commit,
    bind,
    replace(next: Recipient[]) {
      items = next.map((p) => ({ ...p }));
      draw();
    },
    list: () => items.map((p) => ({ ...p })),
    mailboxes: () => items.map((p) => p.mailbox),
    count: () => items.length,
  };
}

export function recipientRows(prefix: string) {
  // The label of each address that a chip showed (the name of the person), kept so that a write that replaced the chips can be taken back with the same labels.
  const labels = new Map<string, string>();
  const opened = { cc: false, bcc: false };
  const input = (kind: Kind) => $<HTMLInputElement>(`${prefix}-${kind}-input`);
  const chips: Record<Kind, ReturnType<typeof addressChips>> = {
    to: addressChips(
      () => $(`${prefix}-to-field`),
      () => input("to"),
    ),
    cc: addressChips(
      () => $(`${prefix}-cc-field`),
      () => input("cc"),
    ),
    bcc: addressChips(
      () => $(`${prefix}-bcc-field`),
      () => input("bcc"),
    ),
  };

  function syncRows() {
    for (const kind of ["cc", "bcc"] as const) {
      if (chips[kind].count()) opened[kind] = true;
      $(`${prefix}-${kind}-row`).hidden = !opened[kind];
      $(`${prefix}-${kind}-open`).hidden = opened[kind];
    }
  }

  function fill(to: Recipient[], cc: Recipient[]) {
    for (const p of [...to, ...cc]) labels.set(p.mailbox, p.label);
    chips.to.replace(to);
    chips.cc.replace(cc);
    chips.bcc.draw();
    syncRows();
  }

  return {
    fill,
    // An address that a chip showed keeps its label (so the way back of a write finds the chips as they were). The address typed in the field stays.
    set(kind: Kind, text: string) {
      chips[kind].replace(addressesOf(text).map((a) => ({ label: labels.get(a) ?? a, mailbox: a })));
      syncRows();
    },
    reset(to: Recipient[], cc: Recipient[]) {
      opened.cc = opened.bcc = false;
      for (const kind of KINDS) input(kind).value = "";
      chips.bcc.replace([]);
      fill(to, cc);
    },
    snapshot(): RecipientsSnapshot {
      return {
        to: chips.to.list(),
        cc: chips.cc.list(),
        bcc: chips.bcc.list(),
        openCc: opened.cc,
        openBcc: opened.bcc,
        inputTo: input("to").value,
        inputCc: input("cc").value,
        inputBcc: input("bcc").value,
      };
    },
    restore(snap: RecipientsSnapshot) {
      for (const p of [...snap.to, ...snap.cc, ...snap.bcc]) labels.set(p.mailbox, p.label);
      opened.cc = snap.openCc;
      opened.bcc = snap.openBcc;
      input("to").value = snap.inputTo;
      input("cc").value = snap.inputCc;
      input("bcc").value = snap.inputBcc;
      chips.to.replace(snap.to);
      chips.cc.replace(snap.cc);
      chips.bcc.replace(snap.bcc);
      syncRows();
    },
    commitAll() {
      for (const kind of KINDS) chips[kind].commit();
    },
    mailboxes: (kind: Kind) => chips[kind].mailboxes(),
    init() {
      for (const kind of KINDS) chips[kind].bind();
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
