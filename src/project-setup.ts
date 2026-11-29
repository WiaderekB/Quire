import { api } from "./api";
import type { ImportedTemplates } from "./api";
import { select } from "./controls";
import { icon } from "./icons";
import type { Template } from "../desktop/templates.mjs";

function button(label: string, kind = "secondary-button") {
  const control = document.createElement("button");
  control.type = "button";
  control.className = kind;
  control.textContent = label;
  return control;
}

function inlineError() {
  const error = document.createElement("p");
  error.className = "setup-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  return error;
}

function handle(button: HTMLButtonElement, error: HTMLElement, action: () => Promise<void>) {
  button.addEventListener("click", async () => {
    button.disabled = true;
    error.hidden = true;
    try {
      await action();
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason);
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}

export function projectLocationField(initial: string, name: HTMLInputElement) {
  const root = document.createElement("div");
  root.className = "project-location";
  const label = document.createElement("span");
  label.textContent = "Save in";
  label.className = "setup-label";
  const row = document.createElement("div");
  row.className = "project-location-row";
  const mark = document.createElement("span");
  mark.className = "location-icon";
  mark.innerHTML = icon("folder");
  const destination = document.createElement("output");
  const folderName = document.createElement("strong");
  const folderPath = document.createElement("small");
  destination.append(folderName, folderPath);
  const choose = button("Choose…");
  choose.setAttribute("aria-label", "Choose project location");
  const location = document.createElement("input");
  location.type = "hidden";
  location.name = "location";
  location.value = initial;
  const preview = document.createElement("small");
  preview.className = "project-destination";
  const error = inlineError();
  const update = () => {
    const separator = location.value.lastIndexOf("/");
    folderName.textContent = location.value.slice(separator + 1) || "/";
    folderPath.textContent = location.value.slice(0, separator) || "/";
    folderPath.hidden = location.value === "/";
    destination.title = location.value;
    destination.setAttribute("aria-label", `Parent folder ${location.value}`);
    const folder = name.value.trim();
    preview.hidden = !folder;
    preview.textContent = folder ? `Creates “${folder}” here` : "";
  };
  handle(choose, error, async () => {
    const next = await api.chooseProjectLocation(location.value);
    if (next !== null) location.value = next;
    update();
  });
  name.addEventListener("input", update);
  update();
  row.append(mark, destination, choose);
  root.append(label, row, location, preview, error);
  return root;
}

function templateImporter(target: HTMLElement, onImport: (entry: Template) => Promise<void>, library = false) {
  const add = button("Add .cls files…");
  add.classList.add("template-import-button");
  const mark = document.createElement("span");
  mark.className = "template-import-icon";
  mark.innerHTML = icon("upload");
  add.prepend(mark);
  if (library) {
    const hint = document.createElement("span");
    hint.className = "template-import-hint";
    hint.textContent = "Choose or drop classes here";
    add.append(hint);
  }
  const feedback = document.createElement("div");
  feedback.className = "template-import-feedback";
  feedback.setAttribute("role", "status");
  const error = inlineError();

  async function load(action: () => Promise<ImportedTemplates | null>) {
    if (add.disabled) return;
    add.disabled = true;
    error.hidden = true;
    try {
      const result = await action();
      if (!result) return;
      const { added, skipped } = result;
      feedback.replaceChildren();
      if (added.length) {
        const summary = document.createElement("p");
        summary.textContent = added.length === 1 ? `Added ${added[0].className}.cls` : `Added ${added.length} classes`;
        feedback.append(summary);
        await onImport(added[0]);
      }
      if (skipped.length) {
        const details = document.createElement("ul");
        details.className = "template-import-skipped";
        for (const { name, reason } of skipped) {
          const issue = document.createElement("li");
          issue.textContent = `${name} · ${reason}`;
          details.append(issue);
        }
        feedback.append(details);
      }
      if (!added.length && !skipped.length) feedback.textContent = "Choose or drop local .cls files.";
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason);
      error.hidden = false;
    } finally {
      add.disabled = false;
    }
  }

  add.addEventListener("click", () => void load(() => api.importTemplates()));
  target.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = add.disabled ? "none" : "copy";
    target.classList.toggle("template-dragging", !add.disabled);
  });
  target.addEventListener("dragleave", event => {
    if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) target.classList.remove("template-dragging");
  });
  target.addEventListener("drop", event => {
    target.classList.remove("template-dragging");
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    void load(() => api.dropTemplates(files));
  });

  return { add, feedback, error };
}

export function projectTemplateField(templates: Template[], selected = "") {
  const root = document.createElement("div");
  root.className = "project-template";
  const row = document.createElement("div");
  row.className = "project-template-row";
  const label = select("Template", "template", [], "");
  const chooser = label.querySelector("select")!;
  const details = document.createElement("p");
  details.className = "template-details";

  function update() {
    const entry = templates.find(template => template.id === chooser.value);
    details.replaceChildren();
    details.hidden = !entry;
    if (entry) {
      const code = document.createElement("code");
      code.textContent = entry.className + ".cls";
      details.append(code, document.createTextNode(entry.description));
    }
  }
  function populate(selected: string) {
    chooser.replaceChildren(new Option("Blank project", "", false, !selected));
    for (const [caption, group] of [
      ["Built-in classes", templates.filter(template => !template.imported)],
      ["Your classes", templates.filter(template => template.imported)],
    ] as const) {
      if (!group.length) continue;
      const options = document.createElement("optgroup");
      options.label = caption;
      options.append(...group.map(template => new Option(template.label, template.id, false, template.id === selected)));
      chooser.append(options);
    }
    update();
  }
  const { add, feedback, error } = templateImporter(root, async added => {
    templates = await api.listTemplates();
    populate(added.id);
    chooser.focus();
  });
  chooser.addEventListener("change", update);
  populate(selected);
  row.append(label, add);
  root.append(row, details, feedback, error);
  return root;
}

export function templateLibrary(templates: Template[], useTemplate: (id: string) => void) {
  const root = document.createElement("div");
  root.className = "template-library";
  const list = document.createElement("ul");
  list.setAttribute("aria-label", "LaTeX document classes");
  const { add, feedback, error } = templateImporter(root, async () => {
    templates = await api.listTemplates();
    render();
  }, true);
  const render = () => {
    list.replaceChildren(...templates.map(template => {
      const row = document.createElement("li");
      row.dataset.template = template.id;
      const mark = document.createElement("span");
      mark.className = "template-library-icon";
      mark.innerHTML = icon("structure");
      const content = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = template.label;
      const hint = document.createElement("small");
      hint.textContent = template.className + ".cls";
      content.append(name, hint);
      const actions = document.createElement("div");
      actions.className = "template-library-actions";
      const use = button("Use");
      use.setAttribute("aria-label", `Use ${template.label} template`);
      use.addEventListener("click", () => useTemplate(template.id));
      actions.append(use);
      row.append(mark, content, actions);
      if (template.imported) {
        const remove = button("Remove", "text-link");
        remove.setAttribute("aria-label", `Remove ${template.className} from the library`);
        handle(remove, error, async () => {
          if (!await api.removeTemplate(template.id)) return;
          templates = await api.listTemplates();
          render();
          add.focus();
        });
        actions.prepend(remove);
      }
      return row;
    }));
  };
  render();
  root.append(add, feedback, error, list);
  return root;
}
