const { setTimeout: wait } = require("node:timers/promises");

const path = process.env.CONTROL;
// A cold server can return a quick 503 while it opens the weights. Reuse
// the private client briefly for fixed examples only. Never replay a switch,
// an application request or any text from the playground.
const probe = /^(probe|second)\/shelter-ai-run-[a-f0-9]{32}$/.test(path);
const until = probe && process.env.WARM === "1" ? Date.now() + 8000 : 0;

async function request() {
  for (;;) {
    const response = await fetch("http://127.0.0.1:8809/" + path, {
      method: path === "stats" ? "GET" : "POST",
      signal: AbortSignal.timeout(34000),
      redirect: "error",
    });
    if (response.ok) {
      process.stdout.write(JSON.stringify(await response.json()));
      return;
    }
    await response.body?.cancel();
    if (response.status !== 503 || Date.now() >= until) {
      process.exitCode = response.status === 429 ? 29 : 3;
      return;
    }
    await wait(1000);
  }
}
request().catch(() => {
  process.exitCode = 4;
});
