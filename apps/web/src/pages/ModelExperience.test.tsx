// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { I18nProvider } from "@/i18n";
import { api } from "@/api/client";
import type { ManagedModel, ModelReview } from "@/api/model-types";
import { ProjectModel, acceptsModel } from "@/components/services/ProjectModel";
import type { Project } from "@/types";
import { ModelPage } from "./ModelPage";
import { ModelSetupPage } from "./ModelSetupPage";
import { ModelPlayground } from "@/components/services/ModelPlayground";
import { ModelApps } from "@/components/services/ModelApps";

beforeEach(() =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  ),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const project = {
  id: "prj_demo",
  name: "Live site",
  activeDeploymentId: "dep_live",
  buildType: "auto",
  currentDeployment: { runtimeKind: "node" },
};
function show(element: React.ReactNode, url = "/", models: ManagedModel[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["models"], { models });
  client.setQueryData(
    ["projects"],
    [project, { ...project, id: "static", name: "Static site", buildType: "static" }],
  );
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <I18nProvider>{element}</I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const GiB = 1024 ** 3;
const info = {
  repository: "Infin8-AI/laya",
  runtime: "laya",
  task: "classify" as const,
  license: "mit",
  bytes: 650000000,
  file: "multilingual",
  revision: "a".repeat(40),
};
const ready: ManagedModel = {
  id: "mdl_test",
  state: "ready",
  revision: 3,
  desired: info,
  active: info,
  bindings: [],
  job: null,
  updatedAt: new Date().toISOString(),
  checkedAt: new Date().toISOString(),
  testedAt: null,
  metrics: null,
  example: null,
  errorCode: null,
};
it("keeps the license and exact source visible and discloses the full version on request", async () => {
  const user = show(
    <Routes>
      <Route path="/services/models/:id" element={<ModelPage />} />
    </Routes>,
    "/services/models/mdl_test?tab=settings",
    [ready],
  );
  expect(screen.getByText("License · MIT")).toBeTruthy();
  expect(screen.getByRole("link", { name: info.repository }).getAttribute("href")).toBe(
    "https://huggingface.co/" + info.repository + "/tree/" + info.revision,
  );
  const summary = screen.getByText("Version details");
  const version = screen.getByText(info.revision).closest("details");
  expect(version?.open).toBe(false);
  await user.click(summary);
  expect(version?.open).toBe(true);
});

function review(fits: boolean): ModelReview {
  return {
    model: info,
    reviewId: fits ? "mrv_review" : null,
    choices: [],
    expiresAt: Date.now() + 900000,
    capacity: {
      fits,
      reason: fits ? null : "MODEL_MEMORY_LOW",
      requiredDisk: 10 * GiB,
      requiredMemory: 7 * GiB,
      availableMemory: (fits ? 8 : 4) * GiB,
      availableDisk: 16 * GiB,
      cores: 4,
      measuredAt: Date.now(),
    },
  };
}
it("detects the Laya link, reports insufficient RAM and invalidates a successful check on edit", async () => {
  const inspect = vi
    .spyOn(api, "inspectModel")
    .mockResolvedValueOnce(review(false))
    .mockResolvedValueOnce(review(true));
  const install = vi.spyOn(api, "modelAction");
  const user = show(<ModelSetupPage />);
  const input = screen.getByRole("textbox", { name: /Hugging Face repository/ });
  await user.clear(input);
  await user.type(input, "https://huggingface.co/Infin8-AI/laya");
  await user.click(screen.getByRole("button", { name: "Check server" }));
  expect(inspect.mock.calls[0]?.[0]).toMatchObject({
    task: "classify",
    repository: "https://huggingface.co/Infin8-AI/laya",
  });
  expect(await screen.findByText(/Not enough free memory/)).toBeTruthy();
  expect(screen.getByText("MIT")).toBeTruthy();
  expect((input as HTMLInputElement).value).toBe("Infin8-AI/laya");
  expect(screen.queryByRole("button", { name: "Install and test" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByRole("button", { name: "Install and test" })).toBeTruthy();
  await user.clear(input);
  expect(screen.queryByRole("button", { name: "Install and test" })).toBeNull();
  expect(install).not.toHaveBeenCalled();
});
it("distinguishes a busy server from insufficient space and allows a new check", async () => {
  const high = review(true);
  high.capacity.serverBusy = true;
  vi.spyOn(api, "inspectModel").mockResolvedValueOnce(high).mockResolvedValueOnce(review(true));
  const user = show(<ModelSetupPage />);
  await user.click(screen.getByRole("button", { name: "Check server" }));
  expect(await screen.findByText(/The server is busy/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Install and test" }).hasAttribute("disabled")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText(/Enough capacity for a trial run/)).toBeTruthy();
  expect(screen.queryByText(/The server is busy/)).toBeNull();
});
it("keeps the approved GGUF selection on recheck and clears it when the repository changes", async () => {
  const repository = "Qwen/Qwen3-0.6B-GGUF";
  const choices = [
    { file: "large.Q4_K_M.gguf", bytes: 3 * GiB },
    { file: "small.Q3.gguf", bytes: 390000000 },
  ];
  const variant = (index: number, fits = true): ModelReview => ({
    ...review(fits),
    choices,
    model: { ...info, ...choices[index]!, repository, task: "generate" },
  });
  const inspect = vi
    .spyOn(api, "inspectModel")
    .mockResolvedValueOnce({ ...variant(1), suggestedForCapacity: true })
    .mockResolvedValueOnce(variant(0, false))
    .mockResolvedValueOnce(variant(0))
    .mockResolvedValueOnce(variant(1));
  const install = vi.spyOn(api, "modelAction");
  const user = show(<ModelSetupPage />);
  await user.click(screen.getByRole("button", { name: "Check server" }));
  expect(await screen.findByText(/A smaller file fits/)).toBeTruthy();
  const select = screen.getByRole("combobox", { name: /Model file/ }) as HTMLSelectElement;
  expect(select.value).toBe(choices[1]!.file);
  await user.selectOptions(select, choices[0]!.file);
  expect(await screen.findByText(/Not enough free memory/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Install and test" })).toBeNull();
  expect(screen.getByRole("button", { name: "Suggest a file" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByRole("button", { name: "Install and test" });
  for (const i of [1, 2])
    expect(inspect.mock.calls[i]?.[0]).toMatchObject({ repository, file: choices[0]!.file });
  const input = screen.getByRole("textbox", { name: /Hugging Face repository/ });
  await user.clear(input);
  await user.type(input, "org/new-model");
  await user.click(screen.getByRole("button", { name: "Check server" }));
  expect(inspect.mock.calls[3]?.[0]).toEqual({ repository: "org/new-model", task: "generate" });
  expect(install).not.toHaveBeenCalled();
});
it("requires a fresh capacity check after review expiry", async () => {
  vi.spyOn(api, "inspectModel").mockResolvedValue({ ...review(true), expiresAt: Date.now() - 1 });
  const install = vi.spyOn(api, "modelAction");
  const user = show(<ModelSetupPage />);
  await user.click(screen.getByRole("button", { name: "Check server" }));
  expect(await screen.findByText(/check has expired/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Install and test" }).hasAttribute("disabled")).toBe(true);
  expect(install).not.toHaveBeenCalled();
});
it("only applies the reviewed model to a chosen server app after an explicit production decision", async () => {
  const send = vi.fn();
  const review = vi.spyOn(api, "previewModelConnection").mockResolvedValue({
    projectId: project.id,
    name: project.name,
    activeDeploymentId: "dep_live",
    branch: "main",
    revision: "app_revision",
    variables: ["SHELTER_AI_URL", "SHELTER_AI_TOKEN"],
  });
  const user = show(<ModelApps model={ready} busy={false} initial={project.id} send={send} />);
  const submit = await screen.findByRole("button", { name: "Connect and deploy" });
  expect(review).toHaveBeenCalledOnce();
  expect(screen.queryByText("Static site")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  await user.click(submit);
  expect(send).toHaveBeenCalledWith({
    action: { kind: "model-bind", projectId: project.id, modelId: ready.id },
    revision: 3,
    deploymentId: "dep_live",
    appRevision: "app_revision",
  });
});
it("does not send a prompt while the worker is restarting", async () => {
  const predict = vi.spyOn(api, "predictModel");
  const user = show(<ModelPlayground model={ready} busy={false} send={vi.fn()} available={false} />);
  const submit = screen.getByRole("button", { name: "Run test" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  await user.click(submit);
  expect(predict).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toContain("refresh automatically");
});
it("does not put custom text in a job and clears transient results on edit", async () => {
  const send = vi.fn();
  const predict = vi
    .spyOn(api, "predictModel")
    .mockResolvedValue({ latency: 22, output: { label: "Billing" } });
  const checked = vi.fn();
  const user = show(<ModelPlayground model={ready} busy={false} send={send} onChecked={checked} />);
  const selector = screen.getByRole("combobox", { name: /Example/ });
  if (selector.tagName === "SELECT") await user.selectOptions(selector, "custom");
  else {
    await user.click(selector);
    await user.click(await screen.findByText("My own text"));
  }
  const text = screen.getByRole("textbox", { name: "Text" });
  const categories = screen.getByRole("textbox", { name: /Categories/ });
  await user.type(text, "Please send me my invoice.");
  await user.clear(categories);
  await user.type(categories, "Billing,Billing");
  const submit = screen.getByRole("button", { name: "Run test" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  await user.clear(categories);
  await user.type(categories, "Billing, Delivery");
  await user.click(submit);
  await waitFor(() => expect(predict).toHaveBeenCalledOnce());
  expect(predict.mock.calls[0]?.[0]).toEqual({
    modelId: ready.id,
    revision: 3,
    input: { text: "Please send me my invoice.", labels: ["Billing", "Delivery"] },
  });
  expect(await screen.findByText("Billing")).toBeTruthy();
  expect(checked).toHaveBeenCalledOnce();
  await user.clear(text);
  expect(screen.queryByText("Billing")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("offers only healthy models in a project and links directly to the production review", async () => {
  const app: Project = {
    id: project.id,
    name: project.name,
    activeDeploymentId: project.activeDeploymentId,
    sourceType: "git",
    status: "live",
    deployments: [
      { id: "dep_recent", status: "failed", runtimeKind: "static" },
      { id: project.activeDeploymentId, status: "ready", runtimeKind: "node" },
    ],
  };
  expect(acceptsModel({ ...app, activeDeploymentId: "dep_recent" })).toBe(false);
  const stale = { ...ready, id: "old", checkedAt: null };
  const user = show(<ProjectModel app={app} models={[stale, ready]} />);
  await user.click(screen.getByRole("button", { name: "Add AI" }));
  const healthy = await screen.findByRole("link", { name: /Infin8-AI/ });
  expect(healthy.getAttribute("href")).toBe("/services/models/mdl_test?tab=apps&project=prj_demo");
  expect(screen.getByRole("link", { name: "Add AI" }).getAttribute("href")).toBe(
    "/services/models/new?project=prj_demo",
  );
});

it("preselects a compatible project without starting a deployment", async () => {
  const send = vi.spyOn(api, "modelAction");
  show(<ModelSetupPage />, "/services/models/new?project=prj_demo");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: /App \(optional\)/ }).value).toBe(
    "prj_demo",
  );
  expect(send).not.toHaveBeenCalled();
});

it("allows disconnection while a model is stale and does not request new binding approval", async () => {
  const preview = vi.spyOn(api, "previewModelConnection");
  show(<ModelApps model={{ ...ready, checkedAt: null }} busy={false} initial={project.id} send={vi.fn()} />);
  expect(screen.getByText(/once the model has passed/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Connect and deploy" })).toBeNull();
  expect(preview).not.toHaveBeenCalled();
});

it("does not offer to install a duplicate model while the catalog is unavailable", async () => {
  const app = {
    ...project, sourceType: "git", status: "live", buildType: "auto",
    deployments: [{ id: project.activeDeploymentId, status: "ready", runtimeKind: "node" }],
  } as Project;
  const refetch = vi.fn(async () => {});
  const user = show(
    <ProjectModel app={app} models={[]} query={{ isPending: false, isFetching: false, isError: true, refetch }} />,
  );
  expect(screen.queryByText("Add AI")).toBeNull();
  expect(screen.getByText("Could not load status")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry loading AI models" }));
  expect(refetch).toHaveBeenCalledOnce();
});
