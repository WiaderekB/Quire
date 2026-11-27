import { closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorSelection } from "@codemirror/state";
import type { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { field } from "./controls";
import { icon, iconButton } from "./icons";

type QueryChange = Partial<ConstructorParameters<typeof SearchQuery>[0]>;
type Match = { from: number; to: number };
const countLimit = 10_000;
const scrollToMatch = (range: Match) => EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: "center" });

function updateQuery(view: EditorView, changes: QueryChange, jump = false) {
  const previous = getSearchQuery(view.state);
  const query = new SearchQuery({ ...previous, ...changes, literal: true });
  if (query.eq(previous)) return;
  const effects = [setSearchQuery.of(query)];
  if (jump && query.valid) {
    const next = query.getCursor(view.state, view.state.selection.main.from).next();
    const match = next.done ? query.getCursor(view.state).next() : next;
    if (!match.done) {
      const range = match.value;
      view.dispatch({ selection: EditorSelection.single(range.from, range.to), effects: [...effects, scrollToMatch(range)] });
      return;
    }
  }
  view.dispatch({ effects });
}

function countMatches(state: EditorState, query: SearchQuery) {
  const matches: Match[] = [];
  if (query.valid) {
    const cursor = query.getCursor(state);
    for (let match = cursor.next(); matches.length <= countLimit && !match.done; match = cursor.next()) {
      const { from, to } = match.value;
      matches.push({ from, to });
    }
  }
  return matches;
}

function matchLabel(state: EditorState, query: SearchQuery, matches: Match[]) {
  if (!query.search) return "";
  if (!query.valid) return "Invalid pattern";
  if (!matches.length) return "No matches";
  if (matches.length > countLimit) return "10,000+ matches";
  const { from, to } = state.selection.main;
  const current = matches.findIndex(match => match.from === from && match.to === to);
  return current < 0 ? `${matches.length} ${matches.length === 1 ? "match" : "matches"}` : `${current + 1} of ${matches.length}`;
}

export function fileSearch(openOptions: (view: EditorView) => void) {
  return search({
    top: true, literal: true, scrollToMatch,
    createPanel(view) {
      const dom = document.createElement("div");
      dom.className = "find-strip";
      dom.setAttribute("role", "search");
      dom.setAttribute("aria-label", "Find in file");
      const mark = document.createElement("span");
      mark.className = "find-icon";
      mark.innerHTML = icon("search");
      const input = document.createElement("input");
      input.placeholder = "Find in file";
      input.setAttribute("aria-label", "Find in file");
      input.setAttribute("main-field", "true");
      input.autocomplete = "off";
      input.spellcheck = false;
      const status = document.createElement("span");
      status.className = "find-count";
      status.setAttribute("role", "status");
      const previous = iconButton("chevronUp", "Previous match (Shift+Enter)");
      const next = iconButton("chevronDown", "Next match (Enter)");
      const options = iconButton("settings", "Find and replace options");
      options.setAttribute("aria-haspopup", "dialog");
      const close = iconButton("x", "Close find (Escape)");
      dom.append(mark, input, status, previous, next, options, close);

      let query = getSearchQuery(view.state);
      let matches: Match[] = [];
      let timer = 0;
      input.value = query.search;
      function render() {
        status.textContent = matchLabel(view.state, query, matches);
        status.dataset.invalid = String(!!query.search && !query.valid);
        input.setAttribute("aria-invalid", status.dataset.invalid);
        previous.disabled = next.disabled = !query.valid || !matches.length;
      }
      function count() {
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          matches = countMatches(view.state, query);
          render();
        }, 65);
      }
      input.addEventListener("input", () => updateQuery(view, { search: input.value }, true));
      previous.addEventListener("click", () => { findPrevious(view); input.focus(); });
      next.addEventListener("click", () => { findNext(view); input.focus(); });
      options.addEventListener("click", () => openOptions(view));
      close.addEventListener("click", () => closeSearchPanel(view));
      dom.addEventListener("keydown", event => {
        if (runScopeHandlers(view, event, "search-panel")) event.preventDefault();
        else if (event.key === "Enter" && event.target === input) {
          event.preventDefault();
          if (query.valid) (event.shiftKey ? findPrevious : findNext)(view);
        }
      });
      render();
      return {
        dom, top: true,
        mount() {
          input.focus();
          input.select();
          count();
        },
        update(update) {
          const current = getSearchQuery(update.state);
          if (!current.eq(query) || update.docChanged) {
            query = current;
            if (input.value !== query.search) input.value = query.search;
            count();
          } else if (update.selectionSet) render();
        },
        destroy() { clearTimeout(timer); },
      };
    },
  });
}

export function fileFindOptions(view: EditorView) {
  const query = getSearchQuery(view.state);
  const root = document.createElement("div");
  root.className = "find-options";
  const find = field("Find", "find", { value: query.search, spellcheck: false, autocomplete: "off" });
  const replacement = field("Replace with", "replacement", { value: query.replace, spellcheck: false, autocomplete: "off" });
  const term = find.querySelector("input")!;
  const newText = replacement.querySelector("input")!;
  const filters = document.createElement("div");
  filters.className = "find-options-filters";
  for (const [label, id, checked] of [
    ["Match case", "caseSensitive", query.caseSensitive],
    ["Whole words", "wholeWord", query.wholeWord],
    ["Regular expression", "regexp", query.regexp],
  ] as const) {
    const control = field(label, id, { type: "checkbox", checked });
    control.classList.add("checkbox-field");
    const checkbox = control.querySelector("input")!;
    checkbox.addEventListener("change", () => { updateQuery(view, { [id]: checkbox.checked }, true); render(); });
    filters.append(control);
  }
  const actions = document.createElement("div");
  actions.className = "find-options-actions";
  const status = document.createElement("p");
  status.className = "find-options-status";
  status.setAttribute("role", "status");
  const controls = [
    ["Previous", findPrevious], ["Next", findNext], ["Replace", replaceNext], ["Replace all", replaceAll],
  ] as const;
  const buttons = controls.map(([label, perform], index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = index < 2 ? "secondary-button" : "quiet-button";
    button.textContent = label;
    button.addEventListener("click", () => { perform(view); render(); });
    return button;
  });
  function render() {
    const current = getSearchQuery(view.state);
    const matches = countMatches(view.state, current);
    status.textContent = matchLabel(view.state, current, matches);
    status.hidden = !status.textContent;
    status.dataset.invalid = String(!!current.search && !current.valid);
    term.setAttribute("aria-invalid", status.dataset.invalid);
    buttons.forEach((button, index) => { button.disabled = !matches.length || (index >= 2 && view.state.readOnly); });
  }
  term.addEventListener("input", () => { updateQuery(view, { search: term.value }, true); render(); });
  newText.addEventListener("input", () => updateQuery(view, { replace: newText.value }));
  root.addEventListener("keydown", event => {
    if (event.key !== "Enter" || (event.target !== term && event.target !== newText)) return;
    event.preventDefault();
    if (event.target === newText) buttons[2].click();
    else buttons[event.shiftKey ? 0 : 1].click();
  });
  actions.append(...buttons);
  root.append(find, replacement, filters, actions, status);
  render();
  return root;
}
