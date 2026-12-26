// @vitest-environment jsdom
import { expect, it } from "vitest";
import { releaseDiffModels, labelKeyboardWidget, editorColor, changedFunctionDraft, functionDownloadName, functionSourceBytes, importedFunctionName, MAX_FUNCTION_SOURCE_BYTES, validFunctionName } from "./function-editor";

it("normalizes minified CSS before passing theme colors to the editor", () => {
  expect(editorColor(" #fff ", "#222222")).toBe("#ffffff");
  expect(editorColor("#a0B", "#222222")).toBe("#aa00BB");
  expect(editorColor("#121314", "#222222")).toBe("#121314");
  expect(editorColor("color-mix(in srgb, #000 10%, #fff)", "#222222")).toBe("#222222");
  expect(editorColor("#zz3", "#222222")).toBe("#222222");
});

it("measures the deployment limit in UTF-8 bytes, including multibyte source", () => {
  expect(functionSourceBytes("a".repeat(MAX_FUNCTION_SOURCE_BYTES))).toBe(MAX_FUNCTION_SOURCE_BYTES);
  expect(functionSourceBytes("😀".repeat(65_536))).toBe(MAX_FUNCTION_SOURCE_BYTES);
  expect(functionSourceBytes("😀".repeat(65_536)+"x")).toBeGreaterThan(MAX_FUNCTION_SOURCE_BYTES);
});
it("accepts deployable names and keeps unsafe names out of downloads", () => {
  expect(validFunctionName("send_email-v2")).toBe(true);
  for(const name of ["main","../secret","/tmp/file","hello/world","", "A", "a".repeat(64)]) {
    expect(validFunctionName(name),name).toBe(false);
    expect(functionDownloadName(name),name).toBe("function.ts");
  }
  expect(functionDownloadName("send_email-v2")).toBe("send_email-v2.ts");
});
it("treats both code and a renamed deployment as unsaved edits", () => {
  const saved={name:"hello",source:"Deno.serve(() => new Response('hello'));"};
  expect(changedFunctionDraft({...saved},saved)).toBe(false);
  expect(changedFunctionDraft({...saved,name:"other"},saved)).toBe(true);
  expect(changedFunctionDraft({...saved,source:saved.source+"\n"},saved)).toBe(true);
});
it("keeps the selected function for index.ts imports and accepts safe file names", () => {
  expect(importedFunctionName("index.ts","payments")).toBe("payments");
  expect(importedFunctionName("index.TS","payments")).toBe("payments");
  expect(importedFunctionName("send-email.ts","payments")).toBe("send-email");
  expect(importedFunctionName("../escape.ts","payments")).toBe("payments");
});

it("names only the touch keyboard widget, including late arrivals and language changes", async () => {
  const root = document.createElement("div");
  expect(labelKeyboardWidget(root, "Show keyboard")).toBeUndefined();
  const widgets = document.createElement("div");
  widgets.className = "overlayWidgets";
  root.append(widgets);
  const stop = labelKeyboardWidget(root, "Show keyboard");
  const source = document.createElement("textarea");
  const keyboard = document.createElement("textarea");
  keyboard.className = "iPadShowKeyboard";
  widgets.append(source, keyboard);
  await Promise.resolve();
  expect(keyboard.getAttribute("aria-label")).toBe("Show keyboard");
  expect(source.hasAttribute("aria-label")).toBe(false);
  stop?.();

  const disconnect = labelKeyboardWidget(root, "Tastatur einblenden");
  expect(keyboard.getAttribute("aria-label")).toBe("Tastatur einblenden");
  const replacement = document.createElement("textarea");
  replacement.className = "iPadShowKeyboard";
  widgets.replaceChildren(replacement);
  await Promise.resolve();
  expect(replacement.getAttribute("aria-label")).toBe("Tastatur einblenden");
  disconnect?.();
  keyboard.removeAttribute("aria-label");
  widgets.replaceChildren(keyboard);
  await Promise.resolve();
  expect(keyboard.hasAttribute("aria-label")).toBe(false);
});

it("detaches a comparison before releasing both buffers, once even during repeated cleanup", () => {
  const steps: string[] = [];
  const pair = {
    original: { dispose: () => steps.push("published") },
    modified: { dispose: () => steps.push("draft") },
  };
  let attached: typeof pair | null = pair;
  const editor = {
    getModel: () => attached,
    setModel: (value: null) => {
      attached = value;
      steps.push("detach");
    },
  };
  releaseDiffModels(null);
  releaseDiffModels(editor);
  releaseDiffModels(editor);
  expect(steps).toEqual(["detach", "published", "draft"]);
});
