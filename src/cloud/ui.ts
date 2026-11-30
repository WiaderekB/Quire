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

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function formDialog(title: string, fields: HTMLElement[], submitLabel?: string, submit?: (data: FormData) => Promise<void>) {
  const modal = node("dialog", "cloud-dialog");
  const form = node("form");
  const heading = node("h2", "", title);
  heading.id = "cloud-dialog-title";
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
  if (folders) input.setAttribute("webkitdirectory", "");
  input.addEventListener("change", () => {
    const files = [...input.files ?? []];
    if (files.length) callback(files);
  }, { once: true });
  input.click();
}
