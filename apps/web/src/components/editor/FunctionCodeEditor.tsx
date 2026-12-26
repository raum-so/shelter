import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Editor, {
  DiffEditor as MonacoDiffEditor,
  loader,
  type OnMount,
} from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/i18n";
import { editorColor, labelKeyboardWidget, releaseDiffModels } from "@/utils/function-editor";

self.MonacoEnvironment = {
  getWorker: (_id, label) =>
    label === "typescript" || label === "javascript"
      ? new TypeScriptWorker()
      : new EditorWorker(),
};
loader.config({ monaco });
monaco.typescript.typescriptDefaults.setCompilerOptions({
  target: monaco.typescript.ScriptTarget.ESNext,
  module: monaco.typescript.ModuleKind.ESNext,
  moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
  strict: true,
  noEmit: true,
  allowNonTsExtensions: true,
  lib: ["esnext", "dom"],
});
// Remote modules run in Deno, not this browser. Never fetch their source or types
// with the administrator's browser credentials just to provide editor hints.
monaco.typescript.typescriptDefaults.setDiagnosticsOptions({
  diagnosticCodesToIgnore: [2307],
});
monaco.typescript.typescriptDefaults.addExtraLib(
  `
declare namespace Deno {
  interface HttpServer { finished: Promise<void>; shutdown(): Promise<void>; }
  interface ServeOptions { port?: number; hostname?: string; signal?: AbortSignal; onListen?: (address: {hostname:string;port:number}) => void; }
  function serve(handler: (request: Request) => Response | Promise<Response>): HttpServer;
  function serve(options: ServeOptions, handler: (request: Request) => Response | Promise<Response>): HttpServer;
  namespace env { function get(key: string): string | undefined; function has(key: string): boolean; function toObject(): Record<string,string>; }
  function readTextFile(path: string | URL): Promise<string>;
  function readFile(path: string | URL): Promise<Uint8Array>;
}
`,
  "file:///shelter-deno.d.ts",
);

function followTheme(instance: monaco.editor.IEditor) {
  const theme = () => {
    const dark = document.documentElement.classList.contains("dark");
    const style = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string) =>
      editorColor(style.getPropertyValue(name), fallback);
    monaco.editor.defineTheme("shelter-function", {
      base: dark ? "vs-dark" : "vs",
      inherit: true,
      rules: [
        { token: "comment", foreground: dark ? "AECAB8" : "425E50" },
        { token: "keyword", foreground: dark ? "A5D1FF" : "225680" },
        { token: "string", foreground: dark ? "F9C697" : "8C401D" },
        { token: "type.identifier", foreground: dark ? "8DE2CB" : "1C5C56" },
        { token: "number", foreground: dark ? "D2C2FF" : "643598" },
      ],
      colors: {
        "diffEditor.insertedLineBackground": dark ? "#58B68819" : "#37865611",
        "diffEditor.insertedTextBackground": dark ? "#58B6882A" : "#37865620",
        "diffEditor.removedLineBackground": dark ? "#FF8D9717" : "#CF374111",
        "diffEditor.removedTextBackground": dark ? "#FF8D9726" : "#CF37411E",
        "editor.background": token("--card", dark ? "#151515" : "#ffffff"),
        "editor.foreground": token(
          "--foreground",
          dark ? "#ededed" : "#202020",
        ),
        "editorLineNumber.foreground": token("--muted-foreground", dark ? "#adb3bd" : "#606975"),
        "editorLineNumber.activeForeground": token("--foreground", "#202020"),
        "editorCursor.foreground": token("--primary", "#202020"),
        "editor.selectionBackground": token("--accent", dark ? "#303236" : "#eceff2"),
        "editorWidget.background": token("--card", "#ffffff"),
        "editorWidget.border": token("--border", dark ? "#303236" : "#dfe3e8"),
      },
    });
    monaco.editor.setTheme("shelter-function");
  };
  theme();
  const observer = new MutationObserver(theme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-resolved-theme"],
  });
  instance.onDidDispose(() => observer.disconnect());
}

const editorAppearance = {
  automaticLayout: true,
  fontFamily: '"Geist Mono Variable", monospace',
  fontSize: 13,
  lineHeight: 22,
  minimap: { enabled: false },
  padding: { top: 18, bottom: 18 },
  scrollBeyondLastLine: false,
};

function EditorLoading() {
  const { t } = useI18n();
  return (
    <div
      role="status"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner />
      {t("Loading editor…", "Editor wird geladen…")}
    </div>
  );
}

export interface CodeEditorHandle {
  format(): Promise<void>;
  validateSyntax(): Promise<number>;
  focusProblem(): void;
}
export interface FunctionCodeEditorProps {
  value: string;
  readOnly: boolean;
  label: string;
  onChange(value: string): void;
  onProblems(errors: number, warnings: number): void;
  onCursor(line: number, column: number): void;
  onDeploy(): void;
  onReady(handle: CodeEditorHandle | null): void;
}
export default function FunctionCodeEditor(props: FunctionCodeEditorProps) {
  const { t } = useI18n();
  const callbacks = useRef(props);
  callbacks.current = props;
  const [node, setNode] = useState<HTMLElement | null>(null);
  const keyboard = t("Show keyboard", "Tastatur einblenden");
  useEffect(() => labelKeyboardWidget(node, keyboard), [node, keyboard]);
  useEffect(() => () => callbacks.current.onReady(null), []);
  const mount: OnMount = (instance) => {
    setNode(instance.getDomNode());
    followTheme(instance);
    const cursor = instance.onDidChangeCursorPosition((event) =>
      callbacks.current.onCursor(
        event.position.lineNumber,
        event.position.column,
      ),
    );
    instance.onDidDispose(() => cursor.dispose());
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () =>
      callbacks.current.onDeploy(),
    );
    callbacks.current.onReady({
      format: async () => {
        await instance.getAction("editor.action.formatDocument")?.run();
      },
      validateSyntax: async () => {
        const model = instance.getModel();
        if (!model) throw new Error("Editor is not ready");
        const worker = await (
          await monaco.typescript.getTypeScriptWorker()
        )(model.uri);
        return (await worker.getSyntacticDiagnostics(model.uri.toString()))
          .length;
      },
      focusProblem: () => {
        instance.focus();
        void instance.getAction("editor.action.marker.next")?.run();
      },
    });
  };
  return (
    <Editor
      height="100%"
      language="typescript"
      value={props.value}
      onMount={mount}
      loading={<EditorLoading />}
      onChange={(value) => callbacks.current.onChange(value ?? "")}
      onValidate={(markers) =>
        callbacks.current.onProblems(
          markers.filter((m) => m.severity === monaco.MarkerSeverity.Error)
            .length,
          markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning)
            .length,
        )
      }
      options={{
        ariaLabel: props.label,
        readOnly: props.readOnly,
        ...editorAppearance,
        tabSize: 2,
        insertSpaces: true,
        formatOnPaste: true,
        formatOnType: true,
        wordWrap: "on",
        folding: true,
        glyphMargin: false,
        lineNumbersMinChars: 3,
        bracketPairColorization: { enabled: true },
        renderLineHighlight: "gutter",
        fixedOverflowWidgets: true,
      }}
    />
  );
}

export function FunctionDiff({
  original,
  modified,
}: {
  original: string;
  modified: string;
}) {
  const { t } = useI18n();
  const diff = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  // Detach before the React wrapper disposes its models in a passive effect.
  useLayoutEffect(() => () => {
    releaseDiffModels(diff.current);
    diff.current = null;
  }, []);
  const published = t("Published source", "Veröffentlichter Quellcode");
  const draft = t("Draft source", "Quellcode im Entwurf");
  return (
    <MonacoDiffEditor
      height="100%"
      onMount={(instance) => {
        diff.current = instance;
        followTheme(instance);
        // Inline mode can reset the child labels during initial layout.
        instance.getOriginalEditor().updateOptions({ ariaLabel: published });
        instance.getModifiedEditor().updateOptions({ ariaLabel: draft });
      }}
      loading={<EditorLoading />}
      language="typescript"
      original={original}
      modified={modified}
      theme="shelter-function"
      options={{
        originalAriaLabel: published,
        modifiedAriaLabel: draft,
        diffWordWrap: "on",
        renderOverviewRuler: false,
        lineNumbersMinChars: 2,
        readOnly: true,
        ...editorAppearance,
        renderSideBySide: false,
      }}
    />
  );
}
