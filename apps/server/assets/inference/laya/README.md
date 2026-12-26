# Laya CPU starter

For a managed private model, use [model hosting](../../../../../docs/MODELS.md).
To run the standalone starter, open **Services → Add AI → Classify text**.
Expand **Advanced · Laya as a Docker project** and choose **Set up Laya**.
Choose a project name, generate a fresh access key and save it in your
password manager. Select **Create project** and follow the deployment under
**Projects**.
No domain is created automatically. If you connect one, use HTTPS and
restrict access at the edge. Keep the key on your backend.

The starter uses the multilingual [Infin8-AI Laya checkpoint](https://huggingface.co/Infin8-AI/laya)
for choosing a label from a short list. For example, route a message to the
billing or shipping team. It does not generate conversational replies.

## Request

Send a JSON POST to `/classify` with a bearer key in the Authorization header.
The following example assumes a server-side environment and a trusted HTTPS
origin configured by the operator.

```js
const response = await fetch(new URL("/classify", process.env.LAYA_ORIGIN), {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.LAYA_TOKEN}`
  },
  body: JSON.stringify({
    text: "Where is my parcel?",
    labels: ["Billing", "Shipping"]
  }),
  signal: AbortSignal.timeout(10000)
})
if (!response.ok) throw new Error(`Classifier returned ${response.status}`)
const { label, probabilities } = await response.json()
```

Use 2–8 distinct labels (up to 32 characters each), at most 1,500 text
characters and an 8 KiB request body. Very long inputs can be truncated by
the tokenizer. Public GET requests to `/` and `/health` return readiness only.
A missing or invalid key returns 401. Invalid requests return 413, 415 or
422. The service runs one prediction at a time. Back off on 429 and 503.
The example disables HTTP access logging and does not persist prompts.
Treat input and output as untrusted. Do not use a prediction alone to
authorize access or take irreversible action.

## Operating limits

* The panel sends a four-file ZIP through the ordinary upload flow. The key
  is supplied separately through Shelter's environment settings. To rotate
  it, change `LAYA_TOKEN`, redeploy and update clients. A rollback to a previous
  image does not guarantee restoration of a previous key.
* The admission check requires a recent worker heartbeat, Docker, two logical
  cores, 5 GiB available memory and at least 10 GiB available storage or the
  configured build free-space floor plus 5 GiB, whichever is larger. This is
  a point-in-time check. Plan extra capacity for concurrent deployments.
* The runtime limit is 4 GiB and two CPUs. The Dockerfile installs CPU PyTorch,
  downloads five files at a fixed revision and checks sizes and SHA-256 digests.
  Builds need external package and model access. The model loads locally.
  The base tag and transitive Python dependencies are not fully locked.
  Review the image and licenses before production use.
* No model-specific public port, background model updater, usage quota,
  automatic app binding or data retention service is installed. Apply request
  limits at your gateway. Normal Shelter app network rules still apply.
  Deleting the project follows normal project deletion. Removing an unused
  image is subject to Docker cache retention.

## Local validation

Build this directory as a Docker context. For Python 3.12 tests install
the CPU dependencies in `requirements.txt` and `httpx` in an isolated
environment and run `python -m unittest -v`. To include the real model,
run `python fetch_model.py` once in a clean directory, then run the tests
with `HF_HUB_OFFLINE=1` and `LAYA_TEST_MODEL=./model`. Keep weights outside Git.
