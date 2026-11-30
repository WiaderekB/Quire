import { icon } from "../icons";
import type { Icon } from "../icons";

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

export function button(label: string, action: () => void, kind = "cloud-button-secondary", symbol?: Icon) {
  const control = node("button", kind);
  control.type = "button";
  if (symbol) control.innerHTML = icon(symbol);
  control.append(document.createTextNode(label));
  control.addEventListener("click", action);
  return control;
}

export function tool(symbol: Icon, label: string, action: () => void, className = "cloud-icon-button") {
  const control = button("", action, className, symbol);
  control.title = label;
  control.setAttribute("aria-label", label);
  return control;
}

export function iconLink(symbol: Icon, label: string, href: string, className = "cloud-icon-button") {
  const link = node("a", className);
  link.href = href;
  link.title = label;
  link.setAttribute("aria-label", label);
  link.innerHTML = icon(symbol);
  return link;
}

export type MenuItem = { label: string; icon: Icon; action: () => void; danger?: boolean } |
  { label: string; icon: Icon; href: string };
let activeMenu: HTMLElement | undefined;

export function showCloudMenu(anchor: HTMLElement, items: MenuItem[], position?: { x: number; y: number }) {
  activeMenu?.hidePopover();
  const menu = node("div", "cloud-menu");
  activeMenu = menu;
  menu.setAttribute("popover", "auto");
  for (const item of items) {
    if ("href" in item) {
      const link = node("a", "cloud-menu-item");
      link.href = item.href;
      link.innerHTML = icon(item.icon);
      link.append(item.label);
      link.addEventListener("click", () => menu.hidePopover());
      menu.append(link);
    } else {
      menu.append(button(item.label, () => { menu.hidePopover(); item.action(); },
        "cloud-menu-item" + (item.danger ? " cloud-danger" : ""), item.icon));
    }
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.visibility = "hidden";
  menu.showPopover();
  const x = position?.x ?? rect.right - menu.offsetWidth;
  const y = position?.y ?? rect.bottom + 6;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, x)) + "px";
  menu.style.top = Math.max(8, Math.min(window.innerHeight - menu.offsetHeight - 8, y)) + "px";
  menu.style.visibility = "";
  menu.addEventListener("toggle", (event: ToggleEvent) => {
    if (event.newState === "closed") {
      menu.remove();
      if (activeMenu === menu) activeMenu = undefined;
    }
  });
  menu.querySelector<HTMLElement>("button, a")?.focus();
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const actions = [...menu.querySelectorAll<HTMLElement>("button, a")];
    const index = actions.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    actions[(index + (event.key === "ArrowDown" ? 1 : actions.length - 1)) % actions.length]?.focus();
  });
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

let dialogCount = 0;
export function formDialog(title: string, fields: HTMLElement[], submitLabel?: string, submit?: (data: FormData) => Promise<void>) {
  const modal = node("dialog", "cloud-dialog");
  const form = node("form");
  const heading = node("h2", "", title);
  heading.id = "cloud-dialog-title-" + ++dialogCount;
  modal.setAttribute("aria-labelledby", heading.id);
  const error = node("p", "cloud-error");
  error.hidden = true;
  error.setAttribute("role", "alert");
  const actions = node("div", "cloud-buttons");
  const cancel = button(submit ? "Cancel" : "Done", () => modal.close());
  actions.append(cancel);
  let busy = false;
  if (submit && submitLabel) {
    const confirm = node("button", "cloud-button-primary", submitLabel);
    confirm.type = "submit";
    actions.append(confirm);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      confirm.disabled = cancel.disabled = true;
      error.hidden = true;
      try {
        await submit(new FormData(form));
        modal.close();
      } catch (reason) {
        error.hidden = false;
        error.textContent = errorText(reason);
      } finally {
        busy = false;
        confirm.disabled = cancel.disabled = false;
      }
    });
  } else form.addEventListener("submit", event => event.preventDefault());
  modal.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  modal.addEventListener("close", () => modal.remove(), { once: true });
  form.append(heading, ...fields, error, actions);
  modal.append(form);
  document.body.append(modal);
  modal.showModal();
  return { modal, error };
}

export function chooseFiles(multiple: boolean, folders: boolean, callback: (files: File[]) => void) {
  const input = node("input");
  input.type = "file";
  input.multiple = multiple;
  input.hidden = true;
  if (folders) input.setAttribute("webkitdirectory", "");
  input.addEventListener("change", () => {
    const files = [...input.files ?? []];
    input.remove();
    if (files.length) callback(files);
  }, { once: true });
  input.addEventListener("cancel", () => input.remove(), { once: true });
  document.body.append(input);
  input.click();
}
