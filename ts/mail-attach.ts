// The bytes are held in this module's memory as base64, never saved and never logged, and go to Rust with the mail (`send_mail`). Rust decides what may be added (`mail_attach_check`, and the dialog's pick, `mail_attach_pick`).
import type { OutgoingAttachment } from "./bindings/OutgoingAttachment";
import { tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { CLOSE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { listenForFiles } from "./orca-attach.js";

interface Held extends OutgoingAttachment {
  id: number;
  size: number;
}

export interface AttachmentsSnapshot {
  files: { name: string; size: number; data: string }[];
}

function sizeLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error(`${file.name} を読めません`));
    reader.readAsDataURL(file);
  });
}

// `account` is the account the mail goes from, whose backend sets the limit of the files (M-13).
export function mailAttachments(zone: HTMLElement, strip: HTMLElement, open: HTMLButtonElement, card: string, account: () => string) {
  let held: Held[] = [];
  let lastId = 0;
  let busy = false;
  // Counts the times the files were let go: a read that ends after that is for a mail that is gone.
  let epoch = 0;
  // The adds, one after another, so that each file is checked against what the ones before it added.
  let queue: Promise<void> = Promise.resolve();
  const total = () => held.reduce((n, f) => n + f.size, 0);

  function draw() {
    strip.hidden = held.length === 0;
    strip.replaceChildren(
      ...held.map((f) => {
        const chip = tag("span", "mail-attach-chip");
        const x = tag("button", "icon-btn mail-reply-chip-x");
        x.type = "button";
        x.setAttribute("aria-label", `${f.name} を外す`);
        x.innerHTML = CLOSE_SVG;
        x.disabled = busy;
        x.onclick = () => {
          held = held.filter((h) => h.id !== f.id);
          draw();
        };
        chip.append(tag("span", "", f.name), tag("span", "mail-attach-size", sizeLabel(f.size)), x);
        return chip;
      }),
    );
  }

  // Runs `add` after the ones before it; a failure is shown, unless the files were let go meanwhile.
  function enqueue(add: (at: number) => Promise<void>) {
    if (busy) return;
    const at = epoch;
    queue = queue.then(() => add(at)).catch((e) => {
      if (at === epoch) showFailure(card, e);
    });
  }

  listenForFiles(zone, (files) =>
    enqueue(async (at) => {
      for (const file of files) {
        if (at !== epoch) return;
        const name = file.name || "file";
        await invoke("mail_attach_check", { account: account(), name, size: file.size, held: total() });
        const data = await readBase64(file);
        if (at !== epoch) return;
        held.push({ id: ++lastId, name, size: file.size, data });
        draw();
      }
    }),
  );
  open.onclick = () =>
    enqueue(async (at) => {
      const picked = await invoke("mail_attach_pick", { account: account(), held: total() });
      if (at !== epoch) return;
      held.push(...picked.map((p) => ({ id: ++lastId, name: p.name, size: p.size, data: p.data })));
      draw();
    });

  return {
    files: (): OutgoingAttachment[] => held.map(({ name, data }) => ({ name, data })),
    clear() {
      epoch++;
      held = [];
      draw();
    },
    snapshot(): AttachmentsSnapshot {
      return { files: held.map(({ name, size, data }) => ({ name, size, data })) };
    },
    restore(snap: AttachmentsSnapshot) {
      epoch++;
      held = snap.files.map((f) => ({ id: ++lastId, name: f.name, size: f.size, data: f.data }));
      draw();
    },
    setBusy(wait: boolean) {
      if (wait === busy) return;
      busy = wait;
      open.disabled = wait;
      draw();
    },
  };
}
