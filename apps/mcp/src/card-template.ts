/// <reference path="./assets.d.ts" />
import logo from "../../web/public/brand/shelter-icon-64.png";
import dmSans from "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2";
import newsreader from "@fontsource-variable/newsreader/files/newsreader-latin-wght-normal.woff2";

export const cardBrand = `<p class="brand"><img class="mark" src="${logo}" width="26" height="26" alt=""> Shelter</p>`;

export const cardStyles = String.raw`
    @font-face { font-family: "DM Sans"; font-weight: 100 900; font-display: swap; src: url("${dmSans}") format("woff2") }
    @font-face { font-family: Newsreader; font-weight: 200 800; font-display: swap; src: url("${newsreader}") format("woff2") }
    :root {
      color-scheme: light dark;
      --surface: light-dark(#fcfbf8, #172120);
      --text: light-dark(#212c27, #edf2eb);
      --muted: light-dark(#58665f, #abbdb4);
      --line: light-dark(#dce2da, #344340);
      --fill: light-dark(#f1f3ed, #23322f);
      --accent: light-dark(#20563f, #acdcbc);
      --accent-ink: light-dark(#fff, #132d22);
      --accent-surface: light-dark(#e7efe6, #2a4036);
      --positive: light-dark(#176345, #8cd8af);
      --positive-surface: light-dark(#e9f4ec, #253b33);
      --negative: light-dark(#a82e39, #ffabb0);
      --negative-surface: light-dark(#faeced, #402d2f);
      --shade: light-dark(rgb(39 52 38 / .10), rgb(0 0 0 / .24));
      font: 14px/1.45 "DM Sans", system-ui, sans-serif;
      color: var(--text);
    }
    * { box-sizing: border-box }
    body { margin: 0; padding: 3px }
    [hidden] { display: none !important }
    .card { max-width: 720px; margin-inline: auto; padding: clamp(14px, 4vw, 22px); border: 1px solid var(--line); border-radius: 17px; background: var(--surface); box-shadow: 0 2px 6px -4px var(--shade) }
    .brand, .meta, .status, .heading, .actions, .row { display: flex; gap: 8px; align-items: center }
    .brand { margin: 0 0 18px; font-size: 1.15rem; font-weight: 720; letter-spacing: -.042em }
    .mark { border-radius: 23%; object-fit: contain; box-shadow: 0 1px 3px var(--shade) }
    .heading { justify-content: space-between; flex-wrap: wrap; margin-bottom: 16px }
    h1 { margin: 0; font: 495 clamp(1.8rem, 5.2vw, 2.45rem)/1.14 Newsreader, Georgia, serif; letter-spacing: -.042em; overflow-wrap: anywhere }
    p { margin: 0 }
    .subtle, .label, time { color: var(--muted); font-size: .82rem; overflow-wrap: anywhere }
    .tag, code { padding: 2px 6px; border-radius: 5px; background: var(--fill); font-size: .82rem }
    .tag { border: 1px solid var(--line); border-radius: 8px; font-weight: 550 }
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
    button { min-height: 40px; border-radius: 11px; box-shadow: 0 2px 3px -1px var(--shade); border: 1px solid var(--line); background: transparent; padding: 6px 10px; font-weight: 600 }
    button.primary { background: linear-gradient(180deg, #ffffff24, transparent), var(--accent); color: var(--accent-ink); border-color: var(--shade) }
    button:not(.primary):hover, summary:hover { background: var(--fill) }
    button.primary:hover { filter: brightness(1.08) }
    button:disabled { opacity: .66; cursor: default }
    button, .heading > *, .row > * { min-width: 0; max-width: 100%; overflow-wrap: anywhere }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px }
    pre { max-height: 15rem; overflow: auto; font-size: .8rem; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0 }
    summary { padding: 10px 0 4px; font-weight: 650 }
    .row { flex-wrap: wrap; padding: 8px 0; border-top: 1px solid var(--line) }
    @media (pointer:coarse) { button, select { min-height: 44px } }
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
