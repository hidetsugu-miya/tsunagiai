import { defaultValueCtx, Editor, editorViewCtx, editorViewOptionsCtx, rootCtx } from "@milkdown/kit/core";
import { history } from "@milkdown/kit/plugin/history";
import {
  codeBlockSchema,
  commonmark,
  createCodeBlockCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleLinkCommand,
  toggleStrongCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm, toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";
import { DOMSerializer } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import { $prose, $view, callCommand, getMarkdown, replaceAll } from "@milkdown/kit/utils";

// Pele makes no HTML label and no script, and draws with no link and no image; its SVG goes through DOMPurify's SVG profile all the same, as the diagrams of a decision page do (ts/formation-page-blocks.ts).
let drawn = 0;
function draw(source, root) {
  const { pele, DOMPurify } = globalThis;
  if (!pele || !DOMPurify) return null;
  try {
    const { svg, width } = pele.render(source, { fontFamily: getComputedStyle(root).fontFamily, idPrefix: `md-pele-${++drawn}`, links: false, images: false });
    const holder = document.createElement("div");
    holder.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
    const el = holder.querySelector("svg");
    if (!el) return null;
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", "図");
    el.style.maxWidth = `${width}px`;
    return el;
  } catch {
    return null;
  }
}

// Only the look of a code block changes: the document is the same, so the export and the saved text are the same.
// The diagram is drawn when the block is made and never again: once the text of the block changes the diagram goes and the block is code.
const isDiagram = (node) => node.attrs.language === "mermaid";
function diagramView(root) {
  return $view(codeBlockSchema.node, () => (initial) => {
    let node = initial;
    const { dom, contentDOM } = DOMSerializer.renderSpec(document, node.type.spec.toDOM(node));
    const figure = document.createElement("div");
    figure.className = "orca-diagram";
    figure.contentEditable = "false";
    const svg = isDiagram(node) ? draw(node.textContent, root) : null;
    if (svg) {
      figure.append(svg);
      dom.prepend(figure);
      dom.dataset.diagram = "drawn";
      dom.contentEditable = "false";
    }
    return {
      dom,
      contentDOM,
      update: (next) => {
        if (next.type !== node.type || next.attrs.language !== node.attrs.language) return false;
        if (next.textContent !== node.textContent && figure.isConnected) {
          figure.remove();
          delete dom.dataset.diagram;
          dom.removeAttribute("contenteditable");
        }
        node = next;
        return true;
      },
      ignoreMutation: (mutation) => mutation.type !== "selection" && !contentDOM.contains(mutation.target),
    };
  });
}

function make(root, markdown, state, editable = false, diagrams = false) {
  const watch = $prose(
    () =>
      new Plugin({
        view: () => ({
          update: (view, previous) => {
            if (!view.state.doc.eq(previous.doc)) state.onEdit?.();
          },
        }),
      }),
  );
  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, markdown);
      ctx.update(editorViewOptionsCtx, (prev) => ({ ...prev, editable: () => editable }));
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(watch);
  // Only the rich view of a file draws diagrams: the second editor of `normalize` is drawn nowhere, and the posting fields (`compose`) show a mermaid block as code.
  if (diagrams) editor.use(diagramView(root));
  return editor.create();
}

export async function mount(root, markdown) {
  const state = { onEdit: null };
  const editor = await make(root, markdown, state, false, true);
  return {
    destroy: () => editor.destroy(),
    markdown: () => editor.action(getMarkdown()),
    edit: (onEdit) => {
      state.onEdit = onEdit;
      editor.action((ctx) => ctx.get(editorViewCtx).setProps({ editable: () => true }));
    },
  };
}

// The page exports the export again, to know that loading and exporting a text twice gives the same text.
export async function normalize(markdown) {
  const editor = await make(document.createElement("div"), markdown, { onEdit: null });
  const exported = editor.action(getMarkdown());
  await editor.destroy();
  return exported;
}

const COMPOSE_COMMANDS = {
  bold: toggleStrongCommand,
  italic: toggleEmphasisCommand,
  strike: toggleStrikethroughCommand,
  link: toggleLinkCommand,
  orderedList: wrapInOrderedListCommand,
  bulletList: wrapInBulletListCommand,
  quote: wrapInBlockquoteCommand,
  code: toggleInlineCodeCommand,
  codeBlock: createCodeBlockCommand,
};

export async function compose(root, onChange) {
  const state = { onEdit: onChange };
  const editor = await make(root, "", state, true);
  const view = () => editor.action((ctx) => ctx.get(editorViewCtx));
  return {
    destroy: () => editor.destroy(),
    markdown: () => editor.action(getMarkdown()),
    blank: () => view().state.doc.textContent.trim() === "",
    set: (markdown) => editor.action(replaceAll(markdown)),
    focus: () => view().focus(),
    setEditable: (on) => view().setProps({ editable: () => on }),
    run: (name, payload) => {
      editor.action(callCommand(COMPOSE_COMMANDS[name].key, payload));
      view().focus();
    },
  };
}
