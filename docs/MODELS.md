# Private AI models

Shelter can run a small CPU model on the same Linux server as your apps. The managed service is experimental. Allow enough spare memory and disk for a second copy during updates. Test on a disposable server before using it with production traffic.

## First use

1. Open **Services** and add an AI model. Choose **Generate text** or **Classify text**.
2. Enter a public Hugging Face model page or an `owner/repository` name. For example, try [Qwen3 0.6B GGUF](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF) for short completions or [Laya](https://huggingface.co/Infin8-AI/laya) for classification. Selecting an app at this point only saves a choice in the navigation.
3. Choose **Check server**. Check the publisher and license. Expand the details to inspect the file, pinned revision and runtime. If the estimate fits, choose **Install and test**. A check expires after 15 minutes. Editing the input requires a new check.
4. Wait for the worker to download and verify the model, load it in isolation and make a real prediction. **Ready** means a prediction completed on this host. A capacity estimate alone cannot establish that the model works.
5. Try one of the examples in the panel. In **Apps**, review the selected app and approve its production update. Existing app code must make the actual inference request. Connecting does not change repository files or add an AI feature to the application automatically.

### Choosing a model

| Task | Supported artifacts | Runtime |
| --- | --- | --- |
| Generate text | One complete GGUF file up to 4 GiB with size and SHA-256 metadata. Shelter prefers Q4_K_M, then Q4 and Q5. Select a different eligible file in the review if needed. | Pinned CPU [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md), 2,048 tokens of context, one slot. Raw text completion. |
| Classify text | Five pinned files from the multilingual checkpoint in `Infin8-AI/laya`. Choose two to eight labels in your request. | Bundled CPU classifier and tokenizer with verified weights. |

When no file is specified and the preferred variant exceeds current capacity, Shelter also checks the smallest eligible GGUF. A smaller suggestion is marked for review. An explicit selection always stays selected, including when a check is repeated. If the file disappears, review a new suggestion before installation. The selector lists up to 64 variants, including the reviewed file.

Public, unrestricted repositories only. Repository trees, download links, private or gated repositories, split GGUF weights, adapters, projectors and arbitrary Python code are unsupported. Some single-file models need capabilities or context sizes outside this profile. A failed trial stays unavailable. Review licenses and test output quality independently. For a manually maintained Docker project with its own API key, the [standalone classifier](../apps/server/assets/inference/laya/README.md) is available under the advanced classification options.

### Server checks

- The API checks a recent worker heartbeat, Docker availability, fresh host measurements, an x86-64 or ARM64 CPU and at least two logical cores. The worker repeats admission before activation. Stale data blocks installation.
- A high-load warning appears at 90% CPU usage or when one-minute load reaches 1.25 times the logical core count and five-minute load reaches that count. High load is advisory. A timeout during the test prevents activation. Agent results omit host usage and this warning without `agent:host`.
- Laya has a 4 GiB container limit. A GGUF model gets 1.35 times the file size plus 1 GiB rounded up to 256 MiB. The estimate adds 1 GiB of headroom and the configured build memory allowance. It compares with free host resources while current services are still running.
- On disk, reserve the configured build floor, uncached weights and space to prepare the runtime (6 GiB for classification or 2 GiB for generation). The downloader checks remaining space again while streaming. Already staged files are counted only once.
- A task can fail after admission if capacity changes or an artifact is unsupported. Try a smaller eligible file, recover free space or postpone the update. Shelter does not evict other apps or databases to make an update fit.

## Connect a server app

A project can use one managed model. A model can have up to eight bindings. Choose a deployed app with a server runtime. Static apps and previews cannot receive these credentials. Resolve any existing `SHELTER_AI_URL` and `SHELTER_AI_TOKEN` variables before connecting. The worker passes both variables to the production runtime only. It never needs a public domain for inference.

Use this example in server code. Call `predict("classify", { text: "Where is my package?", labels: ["Billing", "Delivery"] })` for the classifier. For a generator, call `predict("generate", { text: "The capital of France is", maxTokens: 12 })`.

```js
async function predict(task, input) {
  const base = process.env.SHELTER_AI_URL
  const token = process.env.SHELTER_AI_TOKEN
  if (!base || !token) throw new Error("Connect a private model first")
  if (!["classify", "generate"].includes(task)) throw new Error("Unknown model task")

  const response = await fetch(base + "/" + task, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token
    },
    body: JSON.stringify(input),
    redirect: "error",
    signal: AbortSignal.timeout(35_000)
  })
  if (response.status === 429) throw new Error("Model busy. Try again later.")
  if (!response.ok) throw new Error("Model request failed")
  return response.json()
}
```

The response contains either `{ "label": "Delivery" }` or `{ "text": "..." }`. Treat text as untrusted. Do not send the key to a browser or expose an unrestricted proxy. Authenticate callers and enforce application limits separately.

- Up to 1,500 characters of text and an 8 KiB request body. Labels must be distinct, trimmed, nonempty and at most 32 characters each. Use `maxTokens` between 1 and 128.
- One active prediction per model. The relay permits up to 20 authenticated requests per minute per app. On HTTP 429 wait at least the indicated `Retry-After` delay. Use a fallback when a model is stopped, updating or unavailable.
- The panel playground sends input through a short-lived encrypted request to the worker. Shelter stores only a fixed test result (a category or character count), status and aggregate metrics. It does not keep a history of typed prompts or responses. Your application controls its own logs and retention.

## Updates and recovery

Review and test a new revision of the same task before switching. The running model remains selected while the worker prepares its candidate. The worker verifies checksums again from a read-only volume without network access, probes the candidate, then switches the private router. If a candidate fails, check which revision is active before trying again. Stop retains the model definition and weights. Disconnect apps before deleting. Unreferenced managed weights are eligible for cleanup.

The worker waits for a new host sample when preparation takes longer than the previous reading stays valid. For the same job and digest it can reuse an offline checksum verification for up to two minutes in the same worker process. A worker restart or changed artifact requires revalidation. A request to the playground verifies the expected active revision at the gateway. Shelter never automatically repeats a user's prompt.

A control-plane backup alone cannot restore the model weights. At startup the worker compares the catalog with its labeled volumes. A confirmed missing volume no longer counts as cached space. Restoring the catalog alone does not start new downloads for stopped models. Restart an affected model to retrieve and verify its pinned files. An interrupted, previously approved installation can resume automatically.

After a restart the worker checks each active runtime in the background. A stopped private gateway can be started again. A missing gateway can be recreated after the worker confirms its ownership boundary. The worker waits for the private listener and tests the selected model before restoring a lost route. It never replaces an unrecognized container. If Docker cannot report the current status, the previous check ages out and new connections require fresh evidence. A failed runtime or missing weights may still require an explicit stop and start.

The worker resumes interrupted preparation under the same operation ID. A download can start again from the beginning. An unavailable or stale model needs a successful check before a new binding. A failed app update retains the previous deployment. Inspect the active configuration after recovery. Keep the installation's data directory and original encryption secret together. The standard control-plane backup does not include model volumes. Record the pinned revision and retain an authorized copy of required artifacts separately if upstream access may be lost.

Codex sees only explicitly granted models. Installation, changing app access, invoking a built-in example and deletion each require a separate permission. See [Codex permissions](CODEX.md) and [the administrator API](API.md).

## Verification and release limits

Run `npm run test:models` only with a disposable Docker daemon and outbound access to the model and image registries. It performs real transfers and creates temporary containers, networks and storage. Allow time for Python and CPU dependencies. Use `SHELTER_TEST_MODEL_BUILDER` to select an already provisioned, bounded Buildx builder for this test. Production uses the worker's managed builder.

Example measurements from one local ARM64 Linux VM with six logical cores and 16 GiB RAM. Each runtime had a two-CPU limit. A trial used 20 application requests, one at a time, short prompts, up to 12 generated tokens or two labels. The figures include contention from other work on the host. Cold time includes new downloads into empty weight volumes and runtime preparation with a warm image cache. Activation measures the interval after preparation through the first successful synthetic result. The request percentiles are measured by the private router and exclude synthetic probes.

| Checkpoint | Cold time | Activation | Median | p95 | Runtime peak RAM |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3 0.6B GGUF | 383 s | 5.4 s | 123 ms | 148 ms | 889 MiB |
| Laya multilingual | 482 s | 31.0 s | 171 ms | 759 ms | 1,660 MiB |

A repeat on the same host under additional load ran alongside the database stack, another model installation and other checks. These figures describe the request phase. Each model served 20 successful requests.

| Checkpoint | Cold time | Activation | Median | p95 | Runtime peak RAM |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3 0.6B GGUF | 397 s | 19.5 s | 1,703 ms | 3,454 ms | 889 MiB |
| Laya multilingual | 698 s | 80.5 s | 885 ms | 2,113 ms | 1,892 MiB |

A subsequent cold run on the isolated ARM64 host again completed all 20 requests for each model. Qwen took 358 seconds to prepare and 4.8 seconds to activate, with a 165 ms median, 263 ms p95 and 889 MiB peak. Laya took 381 seconds to prepare and 10.2 seconds to activate, with a 201 ms median, 323 ms p95 and 1,637 MiB peak. Download and build times depend on network and cache state.

A subsequent router interruption exposed a short recovery deadline for Qwen. After the fix, a worker running both models recovered a stopped Qwen gateway in 77 seconds and recreated a deleted Laya gateway in 69 seconds. Both returned valid results and the deployed app could still reach Supabase. Times include scheduling and polling. The tests do not establish an availability guarantee. The panel playground also includes Docker process startup and local delivery time. Direct requests from an authorized app go through its private relay.

During a separate concurrent image export, the first test could not complete within the deadline. The candidate remained inactive. On a subsequent start from cached artifacts the playground returned a short Qwen completion in 2.0 seconds and classified a German request with Laya in 0.8 seconds. These are individual observations.

This comparison illustrates load sensitivity. It does not isolate a single cause or predict VPS throughput. Native amd64 measurements and workload-specific interference tests are release gates. Verify your own app and backup workload on the target host before rollout.
