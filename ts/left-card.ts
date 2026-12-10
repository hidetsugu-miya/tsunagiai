import { tag } from "./dom.js";

export type LeftCardOptions = {
  title: string;
  date: string;
  dateClass?: string;
  sub: string;
  open: () => void;
  actions: HTMLElement[];
  extra?: HTMLElement | null;
  role?: string;
};

export function leftCardAction(className: string, label: string, svg: string, run: (btn: HTMLButtonElement) => void) {
  const btn = tag("button", `left-item-act ${className}`);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.innerHTML = svg;
  btn.onclick = (e) => {
    e.stopPropagation();
    run(btn);
  };
  return btn;
}

// A button never holds a button, so the actions (and any extra row, like a Meet join link) sit beside the button that opens the item.
export function leftCard({ title, date, dateClass, sub, open, actions, extra, role }: LeftCardOptions) {
  const card = tag("div", "left-item-card");
  if (role) card.setAttribute("role", role);
  const openBtn = tag("button", "left-item-open");
  openBtn.type = "button";
  const head = tag("span", "left-item-head");
  const dateEl = tag("span", dateClass ? `left-item-date ${dateClass}` : "left-item-date", date);
  head.append(tag("span", "left-item-title", title), dateEl);
  openBtn.append(head, tag("span", "left-item-sub", sub));
  openBtn.onclick = open;
  card.append(openBtn);
  if (extra) card.append(extra);
  const actRow = tag("div", "left-item-actions");
  actRow.append(...actions);
  card.append(actRow);
  return { card, date: dateEl };
}
