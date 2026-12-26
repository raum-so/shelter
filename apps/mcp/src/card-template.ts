export const cardStyles = String.raw`
    :root {
      color-scheme: light dark;
      --surface: light-dark(#fff, #161618);
      --text: light-dark(#1d1d1f, #fafafa);
      --muted: light-dark(#566273, #a8adb6);
      --line: light-dark(#dce1e8, #323338);
      --fill: light-dark(#f5f6f8, #212226);
      --accent: light-dark(#202124, #f5f5f5);
      --accent-surface: light-dark(#eceff3, #2b2c31);
      --positive: light-dark(#00684b, #5cdbb0);
      --positive-surface: light-dark(#eaf5ee, #27382f);
      --negative: light-dark(#a02e37, #f4b7bc);
      --negative-surface: light-dark(#faeced, #403033);
      font: 14px/1.45 "Geist Variable", Geist, system-ui, sans-serif;
      color: var(--text);
    }
    * { box-sizing: border-box }
    body { margin: 0; padding: 3px }
    [hidden] { display: none !important }
    .card { max-width: 720px; margin-inline: auto; padding: clamp(14px, 4vw, 22px); border: 1px solid var(--line); border-radius: 12px; background: var(--surface) }
    .brand, .meta, .status, .heading, .actions, .row { display: flex; gap: 8px; align-items: center }
    .brand { margin: 0 0 12px; font-size: .83rem; font-weight: 650 }
    .mark { color: var(--surface); background: var(--accent); padding: 2px 6px; border-radius: 5px }
    .heading { justify-content: space-between; flex-wrap: wrap; margin-bottom: 16px }
    h1 { margin: 0; font-size: clamp(1.25rem, 5vw, 1.65rem); letter-spacing: -.035em; overflow-wrap: anywhere }
    p { margin: 0 }
    .subtle, .label, time { color: var(--muted); font-size: .82rem; overflow-wrap: anywhere }
    .tag, code { padding: 2px 6px; border-radius: 5px; background: var(--fill); font-size: .82rem }
    .tag { border: 1px solid var(--line); border-radius: 999px }
    .summary { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px }
    .tile { display: grid; align-content: start; gap: 4px; background: var(--fill); border-radius: 10px; padding: 12px; min-width: 0 }
    .status { font-size: .96rem; font-weight: 680 }
    .meta { flex-wrap: wrap }
    .positive { color: var(--positive) }
    .negative { color: var(--negative) }
    .tile.positive { background: var(--positive-surface) }
    .tile.negative { background: var(--negative-surface) }
    .tile code { background: var(--surface); color: var(--text) }
    .note, .panel { margin-top: 12px; background: var(--fill); border-radius: 9px; padding: 10px 12px; overflow-wrap: anywhere }
    .actions { margin-top: 12px; flex-wrap: wrap }
    button, summary { font: inherit; color: inherit; cursor: pointer }
    button { min-height: 36px; border-radius: 8px; border: 1px solid var(--line); background: transparent; padding: 6px 10px; font-weight: 600 }
    button.primary { background: var(--accent); color: var(--surface); border-color: transparent }
    button:hover, summary:hover { background: var(--fill) }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px }
    pre { max-height: 15rem; overflow: auto; font-size: .8rem; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0 }
    summary { padding: 10px 0 4px; font-weight: 650 }
    .row { flex-wrap: wrap; padding: 8px 0; border-top: 1px solid var(--line) }
    @media (max-width: 380px) { .summary { grid-template-columns: 1fr } }
`;

export const cardBridge = String.raw`
    const host = window.parent;
    let locale = navigator.language;
    let nextId = 0;
    const pending = new Map();

    function notify(method, params) {
      host.postMessage({ jsonrpc: "2.0", method, params }, "*");
    }

    function request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Host response timed out"));
        }, 12_000);
        pending.set(id, response => {
          clearTimeout(timer);
          if (response.error) reject(new Error("Host rejected the request"));
          else resolve(response.result);
        });
        host.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
      });
    }

    function hostContext(context) {
      if (typeof context?.locale === "string") locale = context.locale;
      document.documentElement.lang = locale?.toLowerCase().startsWith("de") ? "de" : "en";
      if (context?.theme === "light" || context?.theme === "dark") document.documentElement.style.colorScheme = context.theme;
    }


    function connectCard({ name, onResult, onInput, onContext, onError }) {
      window.addEventListener("message", ({ source, data }) => {
        if (source !== host || data?.jsonrpc !== "2.0") return;
        if (data.id != null && pending.has(data.id)) {
          const callback = pending.get(data.id);
          pending.delete(data.id);
          callback(data);
        } else if (data.method === "ui/notifications/tool-input") {
          onInput?.(data.params?.arguments);
        } else if (data.method === "ui/notifications/tool-result") {
          onResult(data.params);
        } else if (data.method === "ui/notifications/host-context-changed") {
          hostContext(data.params);
          onContext();
        } else if (data.method === "ui/resource-teardown" && data.id != null) {
          host.postMessage({ jsonrpc: "2.0", id: data.id, result: {} }, "*");
        }
      });
      request("ui/initialize", {
        appInfo: { name, version: "1.0.0" },
        appCapabilities: { availableDisplayModes: ["inline"] },
        protocolVersion: "2026-01-26"
      }).then(reply => {
        hostContext(reply?.hostContext);
        onContext();
        notify("ui/notifications/initialized", {});
        new ResizeObserver(() => notify("ui/notifications/size-changed", {
          height: Math.ceil(document.body.getBoundingClientRect().height)
        })).observe(document.body);
      }).catch(onError);
    }
`;
