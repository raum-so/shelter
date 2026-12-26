export const MAX_FUNCTION_SOURCE_BYTES = 262_144;

// CSS minification can produce #rgb. Monaco's token theme requires full hex
// values and cannot parse computed expressions such as branding color mixes.
export function editorColor(token: string, fallback: string): string {
  const value = token.trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (/^#[0-9a-f]{3}$/i.test(value)) return value.replace(/[0-9a-f]/gi, digit => digit + digit);
  return fallback;
}

export interface FunctionDraft { name: string; source: string; }
export const functionSourceBytes = (source: string) => new TextEncoder().encode(source).byteLength;
export const validFunctionName = (name: string) => /^[a-z][a-z0-9_-]{0,62}$/.test(name) && name !== "main";
export const changedFunctionDraft = (draft: FunctionDraft, saved: FunctionDraft) => draft.name !== saved.name || draft.source !== saved.source;
export const functionDownloadName = (name: string) => `${validFunctionName(name) ? name : "function"}.ts`;
export function importedFunctionName(filename: string, current: string): string {
  const candidate = filename.replace(/\.ts$/i, "");
  return candidate !== "index" && validFunctionName(candidate) ? candidate : current;
}

// Monaco creates this extra textarea asynchronously on touch devices and
// recreates it when the editor switches back from read-only mode.
export function labelKeyboardWidget(root: HTMLElement | null, label: string) {
  const widgets = root?.querySelector(".overlayWidgets");
  if (!widgets) return;
  const apply = () => {
    const keyboard = widgets.querySelector("textarea.iPadShowKeyboard");
    if (keyboard && !keyboard.hasAttribute("aria-labelledby")) {
      keyboard.setAttribute("aria-label", label);
    }
  };
  apply();
  const observer = new MutationObserver(apply);
  observer.observe(widgets, { childList: true });
  return () => observer.disconnect();
}

interface DiffModelPair {
  original: { dispose(): void };
  modified: { dispose(): void };
}

export function releaseDiffModels(editor: {
  getModel(): DiffModelPair | null;
  setModel(model: null): void;
} | null) {
  const models = editor?.getModel();
  if (!editor || !models) return;
  editor.setModel(null);
  models.original.dispose();
  models.modified.dispose();
}
