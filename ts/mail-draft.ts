// The side keeps what its fields held before each write, and the way back (「元に戻す」) is shown only while the fields still hold what the newest write put there.
import { $ } from "./dom.js";
import { type Fields, registerDraftTarget } from "./screen-bridge.js";

export const NAMES = ["to", "cc", "bcc", "subject", "body"] as const;
export type Texts = Record<(typeof NAMES)[number], string>;

export interface DraftSide {
  // The clicks and the typing in the element that holds the fields make the way back stale.
  undoId: string;
  rootId: string;
  isOpen(): boolean;
  read(): Texts;
  // Takes in what was typed in the address fields and not yet made a chip, so that it is read and replaced like the others.
  settle(): void;
  busy(): boolean;
  // A refusal is a thrown error with a Japanese message.
  write(texts: Partial<Texts>): Promise<void>;
}

const sides: DraftSide[] = [];
const undos = new Map<DraftSide, { before: Partial<Texts>; after: Texts }[]>();

const same = (a: Texts, b: Texts) => NAMES.every((name) => a[name] === b[name]);

// True while a write of Claude Code (or its way back) is on its way: the fields hold the half of it then, which is no change of the owner's.
let writing = false;
async function whileWriting(side: DraftSide, texts: Partial<Texts>) {
  writing = true;
  try {
    await side.write(texts);
  } finally {
    writing = false;
  }
}

// A change of the owner's (or a send) makes every way back unusable, and they are forgotten.
export function refreshUndo() {
  if (writing) return;
  for (const side of sides) {
    const list = undos.get(side);
    const last = list?.[list.length - 1];
    if (list && last && !same(side.read(), last.after)) list.length = 0;
    $(side.undoId).hidden = !list?.length;
    $<HTMLButtonElement>(side.undoId).disabled = side.busy();
  }
}

export function clearUndo(side: DraftSide) {
  undos.delete(side);
  refreshUndo();
}

const openSide = () => sides.find((side) => side.isOpen());

const refusal = (error: string): never => {
  throw new Error(error);
};

async function writeFields(fields: Fields) {
  const side = openSide();
  if (!side) return refusal("新規作成が開いていません");
  if (side.busy()) return refusal("送信の最中のため、書けません");
  side.settle();
  const before = side.read();
  await whileWriting(side, fields);
  const after = side.read();
  const named = NAMES.filter((name) => name in fields && before[name] !== after[name]);
  if (named.length) {
    const list = undos.get(side) ?? [];
    list.push({ before: Object.fromEntries(named.map((name) => [name, before[name]])), after });
    undos.set(side, list);
  }
  refreshUndo();
}

async function undo(side: DraftSide) {
  const last = undos.get(side)?.pop();
  if (!last || side.busy()) return;
  await whileWriting(side, last.before);
  refreshUndo();
}

export function addDraftSide(side: DraftSide) {
  if (sides.length === 0) {
    registerDraftTarget("mail-draft", {
      names: NAMES,
      isOpen: () => openSide() !== undefined,
      read: async () => {
        const open = openSide()!;
        open.settle();
        return open.read();
      },
      write: writeFields,
    });
  }
  sides.push(side);
  const root = $(side.rootId);
  // The press of 「元に戻す」 itself is not one: its write is on its way.
  for (const event of ["input", "click", "change"]) root.addEventListener(event, (e) => e.target === $(side.undoId) || refreshUndo());
  $(side.undoId).onclick = () => void undo(side);
}
