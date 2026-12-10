// The picture of an image path of a terminal (A-8, #2416): a modal over the window of the terminal, the main window or a pop-out. It is no tab of the work pane, and a second image takes the place of the first.
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import { composing, tag } from "./dom.js";
import { CLOSE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import type { TermSource } from "./orca-terminal.js";

let shown: { scrim: HTMLElement; opener: HTMLElement | null } | null = null;
let asked = 0;
let listening = false;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function closeTermImage() {
  if (shown === null) return;
  const { scrim, opener } = shown;
  shown = null;
  scrim.remove();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}

function draw(name: string, path: string, uri: string) {
  const opener = shown?.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  shown?.scrim.remove();
  const scrim = tag("div", "orca-image");
  const box = tag("div", "orca-image-box");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", name);
  const title = tag("span", "orca-image-name", name);
  title.title = path;
  const close = tag("button", "icon-btn");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.onclick = closeTermImage;
  const image = tag("img");
  image.alt = name;
  image.src = uri;
  box.append(tag("div", "orca-image-head"), tag("div", "orca-image-body"));
  box.children[0]!.append(title, close);
  box.children[1]!.append(image);
  scrim.append(box);
  // Only a click on the scrim itself closes: one that starts in the box and ends outside it (a drag) never reaches here as a click on the scrim.
  scrim.addEventListener("click", (event) => {
    if (event.target === scrim) closeTermImage();
  });
  document.body.append(scrim);
  shown = { scrim, opener };
  close.focus({ preventScroll: true });
  if (listening) return;
  listening = true;
  // Before the terminal sees the key: Esc is the modal's, so it is not sent to the session. An Escape that cancels IME conversion is the field's.
  document.addEventListener(
    "keydown",
    (event) => {
      if (shown === null || event.key !== "Escape" || composing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeTermImage();
    },
    true,
  );
}

// A path inside the worktree is read as the picture tab of the file pane reads it, and one outside it by the terminal's own command (this machine's file, or a saved environment's PC through `tsunagiai-mcp --serve`).
export async function openTermImage(source: TermSource, target: OrcaTermPath) {
  const ask = ++asked;
  const uri =
    target.kind === "inside"
      ? await invoke("orca_file_image", { path: source.path, relative: target.path, environment: source.environment })
      : await invoke("orca_term_image", { path: target.path, environment: source.environment });
  // A later ask has taken the place of this one.
  if (ask !== asked) return;
  draw(nameOf(target.path), target.path, uri);
}
