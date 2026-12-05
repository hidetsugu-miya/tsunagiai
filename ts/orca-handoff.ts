import type { OrcaOverview } from "./bindings/OrcaOverview";
import type { OrcaRow } from "./bindings/OrcaRow";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import { getClaude, showModelSlot } from "./claude.js";
import { createComposer } from "./composer.js";
import { composing, isMac, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { CLOSE_SVG, ORCA_SVG, SLACK_SVG } from "./icons.js";
import { type HandoffContext, type HandoffDestination, invoke } from "./ipc.js";
import { type Attachment, drawStrip, listenForFiles, readFiles, uploadAttachments } from "./orca-attach.js";
import type { HandoffCard } from "./orca-handoff-cards.js";
import { openBranchList, type BranchSource, type PickedBranch } from "./orca-branch.js";
import { openMenu } from "./menu.js";
import { labelKeyOf, labelNode, labelOf, onProjectLabelsChange } from "./project-labels.js";
import { elapsed, heldOrca, noticeOf, openInOrca, readDestination, refreshOrca, THIS_MACHINE, worktreeLabel } from "./orca.js";
import { STATUS_LABELS } from "./orca-status.js";
import { setNotice, showFailure } from "./error-card.js";

export interface HandoffItem {
  key: string;
  card: () => HandoffCard | null;
}

export interface HandoffHost {
  root: HTMLElement;
  current: () => HandoffItem | null;
  forced?: boolean;
  onOpen: (open: boolean) => void;
}

interface Session {
  path: string;
  paneKey: string | null;
  handle: string | null;
  environment: string | null;
  seen: boolean;
}

// The conversation about handing an item over, and the choices of its worktree: by item key, so that they belong to the item while another is in view.
interface Form {
  fresh: boolean;
  name: string;
  project: string | null;
  worktree: string | null;
  base: string | null;
  branchMode: "new" | "existing";
  branch: string;
  existing: PickedBranch | null;
}
const forms = new Map<string, Form>();

function formOf(key: string) {
  let form = forms.get(key);
  if (!form) {
    form = { fresh: false, name: "", project: null, worktree: null, base: null, branchMode: "new", branch: "", existing: null };
    forms.set(key, form);
  }
  return form;
}

function dropIdleForm(key: string) {
  const form = forms.get(key);
  if (form && !form.fresh && form.name === "" && form.worktree === null && form.base === null && form.branchMode === "new" && form.branch === "" && form.existing === null) forms.delete(key);
}

const sessions = new Map<string, Session>();
const drafts = new Map<string, string>();
const attached = new Map<string, Attachment[]>();
let chosenProject: string | null = null;
// The worktree a send of an item made and did not finish with (the files or the launch failed after it): a send again with the same project, name, branch, base and destination uses it instead of making another.
const made = new Map<string, { project: string; name: string; branch: string | null; base: string | null; environment: string | null; path: string }>();
// The summary Claude made of the content of an item in a send that did not finish: a send again with the same content uses its points instead of asking Claude again.
const summarised = new Map<string, { context: HandoffContext; points: string[] }>();
// The Orca the panes talk to (a saved environment's name, null for this machine), kept for the next handoff. Undefined until one is chosen: the panes then follow the target of the Orca screen, which a choice here never changes.
let chosenDest: string | null | undefined;
const panes = new Set<HandoffPane>();
let paneCount = 0;
let timer: number | null = null;
const TICK_MS = 1000;
const POLL_MS = 10_000;
const NEW_WORKTREE = "新規作成";
const KIND_ICONS = { slack: SLACK_SVG } as const;

function iconButton(label: string, svg: string, className = "icon-btn") {
  const button = tag("button", className);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.innerHTML = svg;
  return button;
}

// A field that is not shown reads 0 and keeps its height.
function growInput(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  if (input.scrollHeight > 0) input.style.height = `${input.scrollHeight}px`;
}

export class HandoffPane {
  private host: HandoffHost;
  private itemKey: string | null = null;
  private item: HandoffItem | null = null;
  private open = false;
  private drawn = "";
  private keys: Record<string, string> = {};
  private card: HandoffCard | null = null;
  private removed = false;
  // The keys of the items whose hand-over (or follow-up) is on its way. They belong to the item, so a switch of the item loses none.
  private sending = new Set<string>();
  private lastOpen: boolean | null = null;
  private lastMinute = 0;
  private cardDrawn: HandoffCard | null | undefined;
  private overview: OrcaOverview | null = null;
  private readSeq = 0;
  // The `readSeq` of the read of a destination's own lists that is on its way, else 0: the poll of a shown session does not start another while it is.
  private destReading = 0;
  private lastRead = 0;
  private formMain = tag("div", "ho-main ho-whole");
  // The key of the card that says the read of the list (A-28): one for each pane, because the panes of two screens may be drawn at the same time.
  private noticeKey = `orca-handoff:notice:${++paneCount}`;
  private sess: { title: HTMLElement } | null = null;
  private el: {
    chip?: HTMLButtonElement;
    claudeNote?: HTMLElement;
    cardBox?: HTMLElement;
    strip: HTMLElement;
    card?: { title: HTMLElement; meta: HTMLElement };
    destChip?: HTMLButtonElement;
    projectChip?: HTMLButtonElement;
    projectLabel?: HTMLElement;
    name?: HTMLInputElement;
    freshBox?: HTMLElement;
    base?: HTMLButtonElement;
    modeNew?: HTMLButtonElement;
    modeExisting?: HTMLButtonElement;
    branchName?: HTMLInputElement;
    existingChip?: HTMLButtonElement;
    input: HTMLTextAreaElement;
    send: HTMLButtonElement;
  } | null = null;

  constructor(host: HandoffHost) {
    this.host = host;
    listenForFiles(this.formMain, (files) => this.addFiles(files));
    this.follow(true);
    onProjectLabelsChange(() => this.update());
  }

  private follow(on: boolean) {
    if (on) panes.add(this);
    else panes.delete(this);
    if (panes.size > 0 && timer === null) {
      timer = window.setInterval(() => {
        for (const pane of panes) pane.tick();
      }, periodMs("orcaHandoff", TICK_MS));
    } else if (panes.size === 0 && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  }

  private mode() {
    return this.itemKey !== null && sessions.has(this.itemKey) ? "session" : "form";
  }

  private session() {
    return this.itemKey === null ? undefined : sessions.get(this.itemKey);
  }

  private rowOf(s: Session): OrcaRow | undefined {
    return this.overview?.rows.find((r) => (s.paneKey !== null && r.paneKey === s.paneKey) || (s.handle !== null && r.handle === s.handle));
  }

  sync() {
    const item = this.host.current();
    const key = item?.key ?? null;
    if (key !== this.itemKey) {
      if (this.itemKey !== null) dropIdleForm(this.itemKey);
      this.itemKey = key;
      this.removed = false;
      this.card = null;
      this.open = key !== null && (this.host.forced === true || sessions.has(key));
      this.overview = this.screenOverview();
      this.lastRead = 0;
    }
    this.item = item;
    this.draw();
    this.follow(key !== null);
    if (this.lastOpen !== this.open) {
      this.lastOpen = this.open;
      this.host.onOpen(this.open);
    }
    if (this.open && this.lastRead === 0) this.reload(true);
  }

  private get busy() {
    return this.itemKey !== null && this.sending.has(this.itemKey);
  }

  private form() {
    return formOf(this.itemKey!);
  }

  show() {
    this.sync();
    if (this.itemKey === null || this.open) return;
    this.open = true;
    this.lastRead = 0;
    this.sync();
  }

  refreshCard() {
    if (!this.open || this.itemKey === null || this.mode() !== "form" || this.removed || !this.item) return;
    this.card = this.item.card();
    this.drawCard();
  }

  private tick() {
    if (document.hidden) return;
    this.sync();
    this.updateSend();
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.lastMinute) {
      this.lastMinute = minute;
      this.update();
    }
    const s = this.session();
    if (this.open && s && !this.ended(s) && this.overview?.state !== "missing" && Date.now() - this.lastRead >= POLL_MS) this.reload(false);
  }

  private destination() {
    const s = this.session();
    if (s) return s.environment;
    return chosenDest !== undefined ? chosenDest : (this.overview?.target ?? heldOrca()?.target ?? null);
  }

  private screenOverview() {
    const held = heldOrca();
    const want = this.session()?.environment ?? chosenDest;
    return want === undefined || held?.target === want ? held : null;
  }

  private environments() {
    return this.overview?.environments.length ? this.overview.environments : (heldOrca()?.environments ?? []);
  }

  private async reload(force: boolean) {
    if (!force && this.destReading !== 0) return;
    const seq = ++this.readSeq;
    this.lastRead = Date.now();
    const overview = await this.read(force);
    if (seq !== this.readSeq || !this.open) return;
    this.overview = overview;
    this.update();
  }

  private async read(force: boolean) {
    const want = this.session()?.environment ?? chosenDest;
    if (want === undefined || heldOrca()?.target === want) {
      const screen = await refreshOrca(force);
      if (want === undefined || screen?.target === want) return screen;
    }
    const seq = this.readSeq;
    this.destReading = seq;
    try {
      return await readDestination(want ?? null, force);
    } finally {
      if (this.destReading === seq) this.destReading = 0;
    }
  }

  private chooseDestination(name: string | null) {
    if (name === this.destination()) return;
    chosenDest = name;
    chosenProject = null;
    this.overview = null;
    this.update();
    this.reload(true);
  }

  private ended(s: Session) {
    return !this.rowOf(s) && s.seen && this.overview?.state === "ready";
  }

  private paneKeyOf(s: Session) {
    return s.paneKey ?? this.rowOf(s)?.paneKey ?? null;
  }

  private draw() {
    if (!this.open || this.itemKey === null) {
      if (this.drawn) this.host.root.replaceChildren();
      this.drawn = "";
      this.el = null;
      this.sess = null;
      setNotice(this.noticeKey, null);
      return;
    }
    const signature = `${this.mode()}/${this.itemKey}`;
    if (signature !== this.drawn) {
      this.drawn = signature;
      this.keys = {};
      this.cardDrawn = undefined;
      if (this.mode() === "form") this.buildForm();
      else this.buildSession();
      this.update();
    }
  }

  private part(name: string, key: unknown, draw: () => void) {
    const text = JSON.stringify(key);
    if (this.keys[name] === text) return;
    this.keys[name] = text;
    draw();
  }

  private parts() {
    const form = tag("form", "ho-form");
    const cardBox = tag("div", "ho-card-box");
    const strip = tag("div", "attachments");
    strip.hidden = true;
    // The frame of the field (composer.ts) goes in this form, not its own form: the arrow submits this one.
    const frame = createComposer({ prefix: "handoff", label: "Orca への指示" }).firstElementChild as HTMLElement;
    const input = frame.querySelector<HTMLTextAreaElement>(".chat-input")!;
    input.spellcheck = false;
    const send = frame.querySelector<HTMLButtonElement>(".chat-send")!;
    send.type = "submit";
    send.setAttribute("aria-label", "Orca に渡す");
    form.id = "handoff-form";
    input.oninput = () => {
      growInput(input);
      this.updateSend();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      this.handOver();
    };
    return { form, cardBox, strip, frame, input, send };
  }

  private buildForm() {
    const close = iconButton("閉じる", CLOSE_SVG);
    close.onclick = () => {
      this.open = false;
      this.sync();
    };
    const head = tag("div", "ho-head");
    head.append(orcaIcon(), tag("span", "ho-title", "Orca に渡す"), close);
    head.hidden = this.host.forced === true;
    const fresh = tag("div", "ho-new");
    const destChip = tag("button", "review-chip ho-chip ho-destination");
    destChip.type = "button";
    destChip.setAttribute("aria-label", "送り先");
    destChip.setAttribute("aria-haspopup", "menu");
    destChip.onclick = () =>
      openMenu(
        destChip,
        [null, ...this.environments()].map((name) => ({ label: name ?? THIS_MACHINE, color: "var(--accent)", current: name === this.destination(), pick: () => this.chooseDestination(name) })),
      );
    const projectChip = tag("button", "review-chip ho-chip ho-project");
    projectChip.type = "button";
    projectChip.setAttribute("aria-label", "プロジェクト");
    projectChip.setAttribute("aria-haspopup", "menu");
    projectChip.onclick = () =>
      openMenu(
        projectChip,
        (this.overview?.projects ?? []).map((p) => {
          // The search matches the name only.
          const mark = labelOf(this.destination(), p.key);
          return {
            label: p.name,
            color: "var(--accent)",
            current: p.key === chosenProject,
            tag: mark?.text,
            tagColor: mark?.color,
            pick: () => {
              chosenProject = p.key;
              this.update();
              this.el?.input.focus();
            },
          };
        }),
        { search: { label: "プロジェクトを検索", empty: "一致するプロジェクトがありません" } },
      );
    const chip = tag("button", "review-chip ho-chip ho-worktree");
    chip.type = "button";
    chip.setAttribute("aria-label", "worktree");
    chip.setAttribute("aria-haspopup", "menu");
    chip.onclick = () => {
      const form = this.form();
      const picked = this.pickedWorktree();
      openMenu(
        chip,
        [
          ...this.projectWorktrees().map((w) => ({
            label: worktreeName(w),
            sub: w.gitBranch || undefined,
            color: "var(--accent)",
            current: !form.fresh && w.path === picked?.path,
            pick: () => {
              form.fresh = false;
              form.worktree = w.path;
              this.update();
              this.el?.input.focus();
            },
          })),
          {
            label: NEW_WORKTREE,
            color: "var(--accent)",
            current: form.fresh,
            pick: () => {
              form.fresh = true;
              this.update();
              this.el?.name?.focus();
            },
          },
        ],
        { search: { label: "worktree を検索", empty: "一致する worktree がありません" } },
      );
    };
    const name = tag("input", "ho-name");
    name.setAttribute("aria-label", "worktree の名前");
    name.autocomplete = "off";
    name.spellcheck = false;
    name.oninput = () => {
      const form = this.form();
      form.name = name.value;
      this.updateSend();
    };
    const base = tag("button", "review-chip ho-chip ho-base");
    base.type = "button";
    base.setAttribute("aria-label", "作成元");
    base.setAttribute("aria-haspopup", "dialog");
    base.onclick = () => {
      const form = this.form();
      const source = this.branchSource();
      if (!source) return;
      openBranchList(base, source, {
        current: (_kind, branch) => form.base === branch,
        refuseInUse: false,
        pickCurrent: true,
        top: {
          label: "既定",
          current: form.base === null,
          pick: () => {
            form.base = null;
            this.update();
          },
        },
        pick: (b) => {
          form.base = b.name;
          this.update();
        },
      });
    };
    const mode = (existing: boolean) => {
      const b = tag("button", "review-chip ho-chip", existing ? "既存のブランチ" : "新しいブランチ");
      b.type = "button";
      b.onclick = () => {
        this.form().branchMode = existing ? "existing" : "new";
        this.update();
      };
      return b;
    };
    const modeNew = mode(false);
    const modeExisting = mode(true);
    const seg = tag("div", "ho-seg");
    seg.append(modeNew, modeExisting);
    const branchName = tag("input", "ho-branch");
    branchName.setAttribute("aria-label", "ブランチの名前");
    branchName.autocomplete = "off";
    branchName.spellcheck = false;
    branchName.oninput = () => {
      this.form().branch = branchName.value;
      this.updateSend();
    };
    const existingChip = tag("button", "review-chip ho-chip ho-existing");
    existingChip.type = "button";
    existingChip.setAttribute("aria-label", "既存のブランチ");
    existingChip.setAttribute("aria-haspopup", "dialog");
    existingChip.onclick = () => {
      const form = this.form();
      const source = this.branchSource();
      if (!source) return;
      openBranchList(existingChip, source, {
        current: (kind, branch) => form.existing?.kind === kind && form.existing.name === branch,
        refuseInUse: true,
        refuseCurrent: true,
        pickCurrent: true,
        pick: (b) => {
          form.existing = b;
          this.update();
        },
      });
    };
    const field = (title: string, ...controls: HTMLElement[]) => {
      const row = tag("div", "ho-field");
      row.append(tag("span", "ho-field-title", title), ...controls);
      return row;
    };
    const freshBox = tag("div", "ho-fresh");
    freshBox.append(field("名前", name), field("作成元", base), field("ブランチ", seg, branchName, existingChip));
    freshBox.hidden = true;
    // The label of the chosen project (A-56): after the chip, a sibling of it, so that the chip's own text stays the project's name.
    const projectLabel = tag("span", "ho-project-label");
    fresh.append(destChip, projectChip, projectLabel, chip);
    const claudeNote = tag("p", "chat-note", "設定の Claude タブで接続すると、Claude に要約してもらえます");
    const parts = this.parts();
    // Enter is a line break; Cmd+Enter (Ctrl+Enter off macOS) sends, unless it only confirms an IME conversion (as the other Claude conversations).
    parts.input.onkeydown = (e) => {
      if (e.key !== "Enter" || composing(e) || !(isMac ? e.metaKey : e.ctrlKey)) return;
      e.preventDefault();
      this.handOver();
    };
    parts.form.classList.add("ho-fill");
    parts.form.append(fresh, freshBox, claudeNote, parts.cardBox, parts.strip, parts.frame);
    this.formMain.replaceChildren(head, parts.form);
    this.sess = null;
    this.el = { chip, claudeNote, destChip, projectChip, projectLabel, name, freshBox, base, modeNew, modeExisting, branchName, existingChip, cardBox: parts.cardBox, strip: parts.strip, input: parts.input, send: parts.send };
    this.card = this.item?.card() ?? null;
    this.host.root.replaceChildren(this.formMain);
    // After the form is in the page, so that the field grows to the height of a text of several lines.
    this.restoreDraft(parts.input);
    // The model and effort of the summary, in the frame of the field (they need the pane in the page).
    showModelSlot("handoff-model");
  }

  private buildSession() {
    const title = tag("div", "ho-session-title");
    const open = tag("button", "text-btn ho-session-open", "開発画面で開く");
    open.type = "button";
    open.onclick = () => {
      const s = this.session();
      if (s) openInOrca(this.paneKeyOf(s), s.environment, { handle: s.handle });
    };
    const close = iconButton("閉じる", CLOSE_SVG);
    close.onclick = () => this.forget();
    const top = tag("div", "ho-session-top");
    top.append(title, close);
    const card = tag("div", "ho-session-card");
    card.append(top, open);
    const main = tag("div", "ho-main ho-whole");
    main.append(card);
    this.el = null;
    this.sess = { title };
    this.host.root.replaceChildren(main);
  }

  // The text of a failed request or post goes back to its item: to the field when the item is in view and the field is empty (it was built again if the owner left and came back), else it waits for its own item.
  private keepText(key: string, text: string) {
    if (this.itemKey !== key) drafts.set(key, text);
    else if (this.el && !this.el.input.value) {
      this.el.input.value = text;
      growInput(this.el.input);
    }
  }

  private restoreDraft(input: HTMLTextAreaElement) {
    const draft = this.itemKey === null ? undefined : drafts.get(this.itemKey);
    if (draft === undefined) return;
    input.value = draft;
    growInput(input);
    drafts.delete(this.itemKey!);
  }

  private update() {
    if (this.sess) {
      const s = this.session();
      if (!s) return;
      const row = this.rowOf(s);
      if (row) s.seen = true;
      this.part("notice", [this.overview?.state, this.overview?.message], () => this.drawNotice());
      this.part("session", [s, row, this.overview?.state, this.overview?.worktrees, Math.floor(Date.now() / 60_000)], () => this.drawSessionHead());
      return;
    }
    if (!this.el) return;
    this.part("notice", [this.overview?.state, this.overview?.message], () => this.drawNotice());
    const form = this.form();
    this.settle(form);
    this.part("dest", [chosenProject, form.fresh, form.name, form.worktree, form.base, form.branchMode, form.branch, form.existing, this.destination(), this.environments(), this.overview?.projects, this.overview?.worktrees, chosenProject === null ? null : labelKeyOf(this.destination(), chosenProject)], () => this.drawDest());
    this.drawCard();
    const key = this.itemKey;
    const files = key === null ? [] : (attached.get(key) ?? []);
    this.part("attachments", files.map((a) => a.id), () =>
      drawStrip(this.el!.strip, files, (a) => {
        if (key === null || this.busy) return;
        attached.set(key, files.filter((x) => x !== a));
        this.update();
      }),
    );
    this.updateSend();
  }

  private async addFiles(files: File[]) {
    const key = this.itemKey;
    if (!this.el || key === null || this.busy) return;
    const read = await readFiles(files);
    if (read.message !== null) showFailure("orca-handoff", read.message);
    attached.set(key, [...(attached.get(key) ?? []), ...read.files]);
    this.update();
  }

  private drawNotice() {
    const text = noticeOf(this.overview);
    setNotice(this.noticeKey, text === null ? null : { text, warn: this.overview?.state === "missing" });
  }

  private projectWorktrees() {
    const all = chosenProject === null ? [] : (this.overview?.worktrees ?? []).filter((w) => w.projectKey === chosenProject);
    return [...all.filter((w) => w.isMain), ...all.filter((w) => !w.isMain)];
  }

  private pickedWorktree() {
    const list = this.projectWorktrees();
    const path = this.form().worktree;
    return list.find((w) => w.path === path) ?? list.find((w) => w.isMain);
  }

  private worktreeChip() {
    const w = this.pickedWorktree();
    return w ? [worktreeName(w), w.gitBranch].filter(Boolean).join(" ・ ") : "default";
  }

  private branchSource(): BranchSource | undefined {
    const first = this.projectWorktrees()[0];
    return first && chosenProject !== null ? { target: this.destination(), path: first.path, repo: chosenProject } : undefined;
  }

  private settle(form: Form) {
    if (form.project === chosenProject) return;
    form.project = chosenProject;
    form.worktree = null;
    form.base = null;
    form.existing = null;
  }

  private target(form: Form) {
    if (chosenProject === null) return false;
    return form.fresh ? form.branchMode === "new" || form.existing !== null : this.pickedWorktree() !== undefined;
  }

  private drawDest() {
    const { chip, destChip, projectChip, projectLabel, name, freshBox, base, modeNew, modeExisting, branchName, existingChip } = this.el!;
    const form = this.form();
    const destination = this.destination();
    destChip!.textContent = destination ?? THIS_MACHINE;
    destChip!.disabled = destination === null && this.environments().length === 0;
    const projects = this.overview?.projects ?? [];
    if (this.overview !== null && chosenProject !== null && !projects.some((p) => p.key === chosenProject)) chosenProject = null;
    const chosen = projects.find((p) => p.key === chosenProject);
    projectChip!.textContent = chosen ? chosen.name : projects.length ? "プロジェクトを選ぶ" : "プロジェクトがありません";
    projectChip!.disabled = projects.length === 0;
    const mark = chosen ? labelNode(destination, chosen.key) : null;
    projectLabel!.replaceChildren(...(mark === null ? [] : [mark]));
    chip!.textContent = form.fresh ? NEW_WORKTREE : this.worktreeChip();
    chip!.disabled = chosen === undefined;
    if (name!.value !== form.name) name!.value = form.name;
    const existing = form.branchMode === "existing";
    base!.textContent = form.base ?? "既定";
    base!.disabled = existing || this.branchSource() === undefined;
    modeNew!.setAttribute("aria-pressed", String(!existing));
    modeExisting!.setAttribute("aria-pressed", String(existing));
    if (branchName!.value !== form.branch) branchName!.value = form.branch;
    branchName!.hidden = existing;
    existingChip!.hidden = !existing;
    existingChip!.textContent = form.existing?.name ?? "ブランチを選ぶ";
    existingChip!.disabled = this.branchSource() === undefined;
    freshBox!.hidden = !form.fresh;
  }

  // The nodes are kept while the card changes: only their text is set.
  private drawCard() {
    const card = this.removed ? null : this.card;
    if (!this.el || this.cardDrawn === card) return;
    this.cardDrawn = card;
    {
      const el = this.el;
      const box = el?.cardBox;
      if (!el || !box) return;
      if (!card) {
        el.card = undefined;
        return box.replaceChildren();
      }
      if (!el.card) {
        const node = tag("div", "ho-card");
        const row = tag("div", "ho-card-row");
        const icon = tag("span", "ho-card-icon");
        icon.innerHTML = KIND_ICONS[card.kind];
        const title = tag("span", "ho-card-title");
        const meta = tag("span", "ho-card-meta");
        const text = tag("span", "ho-card-text");
        text.append(title, meta);
        const off = iconButton("渡す内容を外す", CLOSE_SVG);
        off.onclick = () => {
          this.removed = true;
          this.drawCard();
          this.updateSend();
          this.el?.input.focus();
        };
        row.append(icon, text, off);
        node.append(row);
        box.replaceChildren(node);
        el.card = { title, meta };
      }
      const ui = el.card;
      if (ui.title.textContent !== card.title) ui.title.textContent = card.title;
      if (ui.meta.textContent !== card.meta) ui.meta.textContent = card.meta;
    }
  }

  private drawSessionHead() {
    const s = this.session();
    const sess = this.sess;
    if (!s || !sess) return;
    const row = this.rowOf(s);
    const worktree = this.overview?.worktrees.find((w) => w.path === s.path);
    const name = row ? `${row.repo} ・ ${row.branch}` : worktree ? worktreeLabel(worktree) : s.path;
    const time = row ? elapsed(row.atMs, Date.now(), row.group === "done") : "";
    const state = row ? [STATUS_LABELS[row.status], time].filter(Boolean).join(" ・ ") : this.ended(s) ? "終了" : "確認中";
    sess.title.replaceChildren(tag("span", "ho-session-name", name), tag("span", "ho-session-state", state));
  }

  private claudeReady() {
    return getClaude()?.state === "ready";
  }

  private updateSend() {
    const el = this.el;
    if (!el) return;
    // Claude summarises the card, so it must be usable while the card is there. The arrow stops while the hand-over is on its way, and so while the summary is made.
    const form = this.form();
    const needsClaude = !this.removed && this.card !== null;
    const ready = !needsClaude || this.claudeReady();
    el.input.disabled = this.busy;
    el.send.disabled = this.busy || !ready || this.overview?.state === "missing" || !el.input.value.trim() || !this.target(form);
    el.claudeNote!.hidden = ready;
  }

  private forget() {
    if (this.itemKey === null) return;
    sessions.delete(this.itemKey);
    this.removed = false;
    this.card = null;
    this.open = this.host.forced === true;
    this.lastRead = 0;
    this.sync();
  }

  // One that an earlier send of the item made with the same project, name and destination is used again, so a retry after a later failure makes none twice.
  private async makeWorktree(key: string, form: Form, project: string, environment: string | null) {
    const { name } = form;
    const existing = form.branchMode === "existing" && form.existing !== null;
    const branch = existing ? form.existing!.localName : form.branch.trim() || null;
    const base = existing ? null : form.base;
    const earlier = made.get(key);
    if (earlier && earlier.project === project && earlier.name === name && earlier.branch === branch && earlier.base === base && earlier.environment === environment) return earlier.path;
    const path = await invoke("orca_worktree_create", { project, name, branch, base, environment });
    made.set(key, { project, name, branch, base, environment, path });
    return path;
  }

  private async summarise(key: string, context: HandoffContext, instruction: string) {
    const earlier = summarised.get(key);
    if (earlier && earlier.context.kind === context.kind && earlier.context.title === context.title && earlier.context.body === context.body) return earlier.points;
    // The instruction goes to Rust for the check of the length only; Claude is not sent it.
    const { points } = await invoke("claude_summarize_handoff", { context, instruction });
    summarised.set(key, { context, points });
    return points;
  }

  private async handOver() {
    const el = this.el;
    const key = this.itemKey;
    if (el === null || key === null || this.busy || this.session()) return;
    const form = this.form();
    const instruction = el.input.value;
    const environment = this.destination();
    const project = chosenProject;
    this.settle(form);
    const own = this.pickedWorktree()?.path ?? null;
    if (!instruction.trim() || project === null || !this.target(form)) return;
    const files = attached.get(key) ?? [];
    const card = this.removed ? null : this.card;
    if (card && !this.claudeReady()) return;
    this.sending.add(key);
    this.update();
    let follow: { paneKey: string | null; handle: string | null } | null = null;
    try {
      const context = card ? { kind: card.kind, title: card.title, body: card.body } : null;
      const summary = context ? await this.summarise(key, context, instruction) : [];
      const worktree = form.fresh ? await this.makeWorktree(key, form, project, environment) : own!;
      const uploaded = files.length ? await uploadAttachments(files, worktree, environment) : [];
      const destination: HandoffDestination = { kind: "new", path: worktree };
      const started = await invoke("orca_handoff", { destination, instruction, files: uploaded.map((f) => f.text), summary, context, environment });
      sessions.set(key, { path: worktree, paneKey: started.paneKey, handle: started.handle, environment, seen: false });
      follow = { paneKey: started.paneKey, handle: started.handle };
      made.delete(key);
      summarised.delete(key);
      forms.delete(key);
      // Only the files sent: one added while the hand-over ran (still being read when it began) stays.
      const left = (attached.get(key) ?? []).filter((a) => !files.includes(a));
      if (left.length) attached.set(key, left);
      else attached.delete(key);
      this.lastRead = 0;
    } catch (e) {
      showFailure("orca-handoff", e);
      this.keepText(key, instruction);
    } finally {
      this.sending.delete(key);
    }
    if (this.itemKey === key) {
      this.sync();
      this.update();
      this.el?.input.focus();
      // The hand-over moves to the Orca screen and selects the session there (A-9), unless the item was left while it ran: `sync()` above asks the host again, and the host has no item once its thread or task, or its screen, is not shown (`host.current()`), so the screen the owner went to is not taken from them.
      if (follow !== null && this.itemKey === key) openInOrca(follow.paneKey, environment, { handle: follow.handle });
    }
  }
}

const worktreeName = (w: OrcaWorktree) => (w.isMain ? "default" : w.branch || w.gitBranch || w.repo);

// The Orca icon, a node each time.
function orcaIcon() {
  const icon = tag("span", "ho-icon");
  icon.innerHTML = ORCA_SVG;
  return icon;
}
