// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { I18nProvider } from "@/i18n";
import { api, ApiError } from "@/api/client";
import { SupabaseCredentials } from "@/components/services/SupabaseCredentials";
import { SupabaseSetup } from "@/components/services/SupabaseSetup";
import { SupabaseBackups } from "@/components/services/SupabaseBackups";
import { SupabaseOverview } from "@/components/services/SupabaseOverview";
import { ProjectDatabase } from "@/components/services/ProjectDatabase";
import { SupabaseConnections } from "@/components/services/SupabaseConnections";
import type { SupabaseInstance, SupabaseConnection, SupabaseConnectionCatalog } from "@/api/supabase-types";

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
function wrap(children: React.ReactNode, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <I18nProvider>{children}</I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
function client() {
  vi.spyOn(api,"previewSupabaseConnection").mockImplementation(async input=>({
    revision:"a".repeat(64),projectId:input.projectId,projectName:"Demo",instanceId:null,siteUrl:input.siteUrl ?? null,
    urlVariable:"SUPABASE_URL",keyVariable:"SUPABASE_ANON_KEY",conflicts:[],changes:["SUPABASE_URL"],unconfirmedVariables:[],
    replacement:false, addRedirect:null, source:"git" as const,branch:"main",liveDeploymentId:null,busy:false,
  }));
  vi.spyOn(api,"checkCloudflareHostname").mockImplementation(async hostname=>({hostname,availability:true,reason:"AVAILABLE",zone:null}));
  const query = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  query.setQueryData(["supabase-connections"], {
    connections: [],
    projects: [
      {
        id: "prj_app",
        name: "Meine App",
        website: "https://app.example.com",
        urlVariable: "VITE_SUPABASE_URL",
        keyVariable: "VITE_SUPABASE_ANON_KEY",
        busy: false,
      },
    ],
  });
  query.setQueryData(
    ["cloudflare-zones"],
    [{ id: "zone", name: "example.com" }],
  );
  query.setQueryData(["smtp"], { configuration: null, verified: false });
  query.setQueryData(["supabase-readiness"], {
    status: "ready",
    checks: {
      memory: true,
      storage: true,
      cpu: true,
      network: true,
      docker: true,
      worker: true,
      cloudflare: true,
    },
  });
  return query;
}
it("sets up from an app with inferred domains and keeps advanced fields optional", async () => {
  const query = client(),
    submit = vi.fn(),
    user = userEvent.setup();
  render(wrap(<SupabaseSetup pending={false} onSubmit={submit} />, query));
  await user.selectOptions(screen.getByLabelText("App"), "prj_app");
  expect((screen.getByLabelText("Database name") as HTMLInputElement).value).toBe(
    "Meine App",
  );
  expect(screen.queryByLabelText("App connection address")).toBeNull();
  expect(screen.queryByLabelText("Domain")).toBeNull();
  expect(screen.queryByLabelText("Your app’s website")).toBeNull();
  expect(screen.queryByText("Still needed")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Create database" }));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "Meine App",
      apiHostname: "meine-app-db.example.com",
      studioHostname: "meine-app-studio.example.com",
      siteUrl: "https://app.example.com",
      connection: { projectId: "prj_app", replace: false, revision:"a".repeat(64),publish:false },
    }),
  );
  query.clear();
});
it("shows actionable capacity problems and does not submit when creation is blocked", async () => {
  const query = client(),
    submit = vi.fn(),
    user = userEvent.setup();
  query.setQueryData(["supabase-readiness"], {
    status: "blocked",
    checks: {
      memory: false,
      storage: true,
      cpu: true,
      network: true,
      docker: true,
      worker: true,
      cloudflare: true,
    },
  });
  render(wrap(<SupabaseSetup pending={false} onSubmit={submit} />, query));
  await user.selectOptions(screen.getByLabelText("App"), "prj_app");
  expect(screen.getByText("More memory is needed")).toBeDefined();
  expect(
    (
      screen.getByRole("button", {
        name: "Create database",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(submit).not.toHaveBeenCalled();
  query.clear();
});
it.each(["refetched", "submitted"])("keeps backup edits visible until a %s policy conflict is reviewed", async (when) => {
  const query = client(), user = userEvent.setup();
  const instance: SupabaseInstance = {
    id: "sb_demo", name: "Sample DB", version: "v1", apiUrl: "https://api.example.invalid",
    studioUrl: "https://studio.example.invalid",status: "running",databasePort: null,error: null,
    createdAt: new Date().toISOString(), settings: {siteUrl:"https://app.example.invalid",redirectUrls:[]},
    jobs: [], backups: [],
  };
  const key = ["supabase-backup-policy", instance.id];
  const policy = { enabled: false,hourUtc: 2, verifyWeekly: false, destination:"local" as const, s3:null, nextAt: null, policyRevision:"c".repeat(64) };
  const updated = {...policy,hourUtc:7,policyRevision:"d".repeat(64)};
  query.setQueryData(key, policy);
  const read = vi.spyOn(api,"supabaseBackupPolicy").mockResolvedValue(updated);
  const save = vi.spyOn(api,"supabaseSaveBackupPolicy").mockRejectedValue(new ApiError("Conflict",409,{code:"BACKUP_POLICY_CHANGED"}));
  render(wrap(<SupabaseBackups instance={instance} busy={false} onAction={vi.fn()} />,query));
  const select = screen.getByLabelText("Start time (UTC)") as HTMLSelectElement;
  const submit = screen.getByRole("button",{name:"Save backup settings"}) as HTMLButtonElement;
  await user.selectOptions(select,"5");
  if (when === "refetched") {
    await act(async () => {query.setQueryData(key,updated)});
    expect(save).not.toHaveBeenCalled();
  } else {
    await user.click(submit);
    await waitFor(()=>expect(save).toHaveBeenCalledWith(instance.id, {...policy,hourUtc:5}));
  }
  expect(await screen.findByText(/The saved backup settings changed/)).toBeTruthy();
  expect(submit.disabled).toBe(true);
  expect(select.value).toBe("5");
  await user.click(screen.getByRole("button",{name:"Discard edits and reload"}));
  await waitFor(()=>expect(select.value).toBe("7"));
  expect(read).toHaveBeenCalledWith(instance.id);
  expect(screen.queryByText(/The saved backup settings changed/)).toBeNull();
  expect(submit.disabled).toBe(true);
  query.clear();
});
it("reviews a specific external destination, cancels and then copies only the selected backup",async()=>{
  const query=client(), user=userEvent.setup();
  const upload=vi.spyOn(api,"supabaseUploadBackup").mockResolvedValue({jobId:"sbj_copy"});
  const now=new Date().toISOString();
  const instance:SupabaseInstance={id:"sb_demo",name:"Sample DB",version:"v1",apiUrl:"https://api.example.invalid",
    studioUrl:"https://studio.example.invalid",status:"running",databasePort:null,error:null,createdAt:now,
    settings:{siteUrl:"https://app.example.invalid",redirectUrls:[]},jobs:[],
    backups:[{id:"sbb_demo",createdAt:now,sizeBytes:4096,version:"v1",status:"ready"}]};
  const storageRevision="a".repeat(64);
  const policy={enabled:false,hourUtc:2,verifyWeekly:false,destination:"s3",nextAt:null,
    storageRevision,storageTarget:"storage.example.invalid/archive",
    s3:{endpoint:"https://storage.example.invalid",region:"eu-central-1",bucket:"archive",accessKeyId:"placeholder",hasSecret:true}};
  const key=["supabase-backup-policy",instance.id];
  query.setQueryData(key,policy);
  query.setQueryData(["supabase-readiness"], {status:"blocked", checks:{memory:false},
    available:{totalMemoryBytes:9*1024**3},requiredMemory:13*1024**3});
  render(wrap(<SupabaseBackups instance={instance} busy={false} onAction={vi.fn()} />,query));
  expect(screen.getByText("13 GB")).toBeTruthy();
  expect(screen.getByText(/Shelter won’t stop any automatically/)).toBeTruthy();
  expect(screen.queryByLabelText("S3 endpoint")).toBeNull();
  expect(screen.getByText(policy.storageTarget)).toBeDefined();
  await user.click(screen.getByRole("button",{name:"Edit storage"}));
  const secret = screen.getByLabelText("Secret access key") as HTMLInputElement;
  expect(secret.required).toBe(false);
  await user.type(screen.getByLabelText("S3 endpoint"),"/other");
  expect(secret.required).toBe(true);
  await user.click(screen.getByRole("button",{name:"Cancel editing"}));
  expect(screen.queryByLabelText("S3 endpoint")).toBeNull();
  const open=()=>user.click(screen.getByRole("button",{name:"Copy externally"}));
  await waitFor(()=>expect((screen.getByRole("button",{name:"Copy externally"}) as HTMLButtonElement).disabled).toBe(false));
  await open();
  expect(await within(screen.getByRole("alertdialog")).findByText(policy.storageTarget)).toBeTruthy();
  await user.click(screen.getByRole("button",{name:"Cancel"}));
  expect(upload).not.toHaveBeenCalled();
  await open();
  await act(async()=>{query.setQueryData(key,{...policy,storageTarget:"storage.example.invalid/moved",storageRevision:"b".repeat(64)});});
  expect(await screen.findByText(/The backup or destination changed/)).toBeTruthy();
  await waitFor(()=>expect((screen.getByRole("button",{name:"Copy backup"}) as HTMLButtonElement).disabled).toBe(true));
  await user.click(screen.getByRole("button",{name:"Cancel"}));
  expect(upload).not.toHaveBeenCalled();
  await open();
  expect(await within(screen.getByRole("alertdialog")).findByText("storage.example.invalid/moved")).toBeTruthy();
  await user.click(screen.getByRole("button",{name:"Copy backup"}));
  await waitFor(()=>expect(upload).toHaveBeenCalledWith(instance.id,"sbb_demo","b".repeat(64)));
  expect(upload).toHaveBeenCalledTimes(1);
  query.clear();
});
it.each(["missing", "stale", "failed", "unbound", "previous storage", "verified"] as const)(
  "shows the matching protection status for %s backup evidence",
  (evidence) => {
    const query = client();
    const instance: SupabaseInstance = {
      id: "sb_demo",
      name: "Demo",
      version: "v1",
      apiUrl: "https://db.example.com",
      studioUrl: "https://studio.example.com",
      status: "running",
      databasePort: null,
      error: null,
      createdAt: new Date().toISOString(),
      settings: { siteUrl: "https://app.example.com", redirectUrls: [] },
      jobs: [],
      backups: [],
    };
    if (evidence !== "stale" && evidence !== "missing") {
      const now = new Date().toISOString();
      instance.backups = [{
        id: "failed-check", status: "ready", version: "v1", sizeBytes: 1024, createdAt: now,
        verification: { checkedAt: now, restoredAt: now, offsiteAt: now,
          currentDestination:evidence!=="previous storage",
          coverage:evidence==="unbound" ? null : "database-auth-storage",
          error: evidence === "failed" ? "BACKUP_VERIFY_FAILED" : null },
      }];
    }
    if (evidence === "stale")
      instance.backups = [
        {
          id: "fresh",
          status: "ready",
          version: "v1",
          sizeBytes: 1024,
          createdAt: new Date().toISOString(),
        },
        {
          id: "old",
          status: "ready",
          version: "v1",
          sizeBytes: 1024,
          createdAt: "2020-01-01T00:00:00Z",
          verification: {
            offsiteAt: "2020-01-01T00:00:00Z",
            restoredAt: "2020-01-01T00:00:00Z",
            checkedAt: null,
            error: null,
          },
        },
      ];
    query.setQueryData(["supabase-backup-policy", instance.id], {
      enabled: false,
    });
    render(
      wrap(
        <SupabaseOverview
          instance={instance}
          connections={[]}
          connectionsReady
          navigate={() => {}}
        />,
        query,
      ),
    );
    expect(screen.getByText("No apps connected yet")).toBeDefined();
    expect(screen.queryByText("Sign-in emails")).toBeNull();
    expect(screen.queryByText(/of 4 ready/)).toBeNull();
    if (evidence === "verified") {
      expect(screen.getByText("Protected")).toBeDefined();
      expect(screen.queryByText("Review protection")).toBeNull();
    } else {
      expect(screen.getByText("Review protection")).toBeDefined();
      if (evidence === "missing") expect(screen.getByText("Not tested")).toBeDefined();
      expect(screen.queryByText("Protected")).toBeNull();
    }
    query.clear();
  },
);

it("explains missing setup information and keeps the domain choice when several are available", async () => {
  const query = client(), submit = vi.fn(), user = userEvent.setup();
  query.setQueryData(["cloudflare-zones"], [{ id: "one", name: "example.com" }, { id: "two", name: "example.org" }]);
  render(wrap(<SupabaseSetup pending={false} onSubmit={submit} />, query));
  expect(screen.getAllByText("Give your database a name").length).toBeGreaterThan(0);
  expect(screen.getByText("Choose an app or enter its website")).toBeDefined();
  expect(screen.getByRole("button", {name: "Create database"}).hasAttribute("disabled")).toBe(true);
  await user.selectOptions(screen.getByLabelText("App"), "prj_app");
  await user.selectOptions(screen.getByLabelText("Domain"), "example.org");
  await user.click(screen.getByRole("button", {name: "Create database"}));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({apiHostname:"meine-app-db.example.org",studioHostname:"meine-app-studio.example.org"}));
  query.clear();
});
it("shows a skipped maintenance window without starting an out-of-hours backup", () => {
  const query = client(), action = vi.fn();
  const instance: SupabaseInstance = {id:"sb_demo",name:"Demo",version:"v1",apiUrl:"https://db.example.com",
    studioUrl:"https://studio.example.com",status:"running",databasePort:null,error:null,createdAt:new Date().toISOString(),
    settings:{siteUrl:"https://app.example.com",redirectUrls:[]},jobs:[],backups:[]};
  const missedAt = "2026-03-05T05:00:00.000Z", nextAt = "2026-03-06T05:00:00.000Z";
  query.setQueryData(["supabase-backup-policy",instance.id], {enabled:true, missedAt, nextAt, hourUtc:5, destination:"local"});
  render(wrap(<SupabaseBackups instance={instance} busy={false} onAction={action}/>,query));
  const alert = screen.getByText(/Backup window missed/).closest('[role=alert]')!;
  expect(Array.from(alert.querySelectorAll("time"), el => el.dateTime)).toEqual([missedAt, nextAt]);
  expect(screen.getByText("Duration unknown for the first backup")).toBeDefined();
  expect(action).not.toHaveBeenCalled();
  query.clear();
});

it("directs a prepared app connection to the remaining deployment step", async () => {
  const query=client(), navigate=vi.fn(), user=userEvent.setup();
  const instance: SupabaseInstance={id:"sb_demo",name:"Demo",version:"v1",apiUrl:"https://db.example.com",studioUrl:"https://studio.example.com",status:"running",databasePort:null,error:null,createdAt:new Date().toISOString(),settings:{siteUrl:"https://app.example.com",redirectUrls:[]},jobs:[],backups:[]};
  query.setQueryData(["supabase-backup-policy",instance.id],{enabled:false});
  render(wrap(<SupabaseOverview instance={instance} connections={[{projectId:"prj_app",projectName:"My app",instanceId:instance.id,instanceName:instance.name,apiUrl:instance.apiUrl,urlVariable:"SUPABASE_URL",keyVariable:"SUPABASE_ANON_KEY",siteUrl:instance.settings.siteUrl,status:"redeploy_required",errorCode:null,serviceStatus:"running",updatedAt:new Date().toISOString()}]} connectionsReady navigate={navigate}/>,query));
  expect(screen.getByText("Your database is ready. Update your app once to activate the connection.")).toBeDefined();
  await user.click(screen.getByRole("button",{name:"Update app"}));
  expect(navigate).toHaveBeenCalledWith("apps");
  query.clear();
});

it.each([
  ["deploying", "Updating app"], ["checking", "Testing connection"],
  ["verified", "Review address"], ["failed", "Test connection"],
] as const)("shows one current task for the affected app during %s", (phase, expected) => {
  const query = client(), time = new Date().toISOString();
  const instance: SupabaseInstance = {id:"sb_demo",name:"Demo",version:"v1",apiUrl:"https://db.example.com",
    studioUrl:"https://studio.example.com",status:"running",databasePort:null,error:null,createdAt:time,
    settings:{siteUrl:"https://app.example.com",redirectUrls:[]},jobs:[],backups:[]};
  query.setQueryData(["supabase-backup-policy", instance.id], {enabled:false});
  const link: SupabaseConnection = {
    projectId:"prj_app",projectName:"Orchard",instanceId:instance.id,instanceName:instance.name,
    apiUrl:instance.apiUrl,urlVariable:"SUPABASE_URL",keyVariable:"SUPABASE_ANON_KEY",siteUrl:instance.settings.siteUrl,
    status:phase === "deploying" ? "redeploy_required" : "ready",errorCode:null,serviceStatus:"running",updatedAt:time,
    suggestedSiteUrl: phase === "verified" ? "https://new.example.com" : null,
    verification: phase === "verified" ? {ok:true, checkedAt:time} : null,
    delivery:{id:"delivery",phase,jobId:null,deploymentId:"active",previousDeploymentId:null,updatedAt:time,
      errorCode:phase === "failed" ? "ACCESS_EXPIRED" : null},
  };
  render(wrap(<SupabaseOverview instance={instance} connections={[link]} connectionsReady navigate={vi.fn()}/>,query));
  expect(screen.queryByRole("button",{name:"Update app"})).toBeNull();
  if (phase !== "failed") expect(screen.queryByRole("button",{name:"Test connection"})).toBeNull();
  if (phase === "failed") expect(screen.getByText(/app is live/i)).toBeDefined();
  expect(screen.getAllByText(expected).length).toBeGreaterThan(0);
  expect(screen.getAllByText("Orchard").length).toBeGreaterThan(1);
  query.clear();
});

it("updates inferred names when switching apps and lets the user edit an inferred website", async () => {
  const query = client(), submit = vi.fn(), user = userEvent.setup();
  query.setQueryData(["supabase-connections"], {
    connections: [],
    projects: [
      { id: "one", name: "First app", website: "https://first.example.com" },
      { id: "two", name: "Second app", website: "https://second.example.com" },
    ],
  });
  render(wrap(<SupabaseSetup pending={false} onSubmit={submit} />, query));
  await user.selectOptions(screen.getByLabelText("App"), "one");
  await user.selectOptions(screen.getByLabelText("App"), "two");
  const name = screen.getByLabelText<HTMLInputElement>("Database name");
  expect(name.value).toBe("Second app");
  await user.clear(name);
  await user.type(name, "Custom");
  await user.selectOptions(screen.getByLabelText("App"), "one");
  expect(name.value).toBe("Custom");
  await user.click(screen.getByRole("button", { name: /Advanced settings/ }));
  const site = screen.getByLabelText<HTMLInputElement>("Your app’s website");
  await user.clear(site);
  expect(site.isConnected).toBe(true);
  await user.type(site, "https://changed.example.com");
  await user.click(screen.getByRole("button", { name: "Create database" }));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ name: "Custom", siteUrl: "https://changed.example.com" }));
  query.clear();
});

it("discards pending credential responses when the access panel closes", async () => {
  const query = client(), user = userEvent.setup();
  type Response = Awaited<ReturnType<typeof api.supabaseCredentials>>;
  let reveal!: (value: Response) => void;
  const response = new Promise<Response>(resolve => { reveal = resolve; });
  const request = vi.spyOn(api, "supabaseCredentials").mockReturnValue(response);
  render(wrap(<SupabaseCredentials id="sb_demo" busy={false} />, query));
  const toggle = screen.getByRole("button", { name: "Connection credentials" });
  await user.click(toggle);
  await user.type(screen.getByLabelText("Current Shelter password"), crypto.randomUUID());
  await user.click(screen.getByRole("button", { name: "Reveal credentials" }));
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(toggle);
  await act(async () => reveal({
    apiUrl: "https://demo.example.com", anonKey: "", serviceRoleKey: "", studioUsername: "",
    studioPassword: "", databaseName: "", databaseUser: "", databasePassword: "", databasePort: null,
  }));
  await user.click(toggle);
  expect(screen.queryByLabelText("App address")).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("Current Shelter password").value).toBe("");
  query.clear();
});

it("requires a preview and explicit production opt-in with a preselected app",async()=>{
  const query=client(),submit=vi.fn(),user=userEvent.setup();
  render(wrap(<SupabaseSetup initialProject={{id:"prj_app",name:"Live",website:"https://app.example.com"}} pending={false} onSubmit={submit}/>,query));
  expect((await screen.findByRole("radio", {name:"Prepare for the next publication"})).getAttribute("aria-checked")).toBe("true");
  await user.click(await screen.findByRole("radio", {name:"Publish and test now"}));
  await user.click(await screen.findByRole("button",{name:"Create and update app"}));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({connection:expect.objectContaining({publish:true,revision:"a".repeat(64)})}));
  query.clear();
});
it("shows variable conflicts even for a first connection and never reuses prior consent",async()=>{
  const query=client(),submit=vi.fn(),user=userEvent.setup();
  const previous = await api.previewSupabaseConnection({projectId:"prj_app"});
  vi.mocked(api.previewSupabaseConnection).mockResolvedValue({...previous,replacement:true,conflicts:["SUPABASE_URL"]});
  render(wrap(<SupabaseSetup initialProject={{id:"prj_app",name:"Live",website:"https://app.example.com"}} pending={false} onSubmit={submit}/>,query));
  const consent=await screen.findByLabelText(/Replace existing Supabase settings/);
  const create = screen.getByRole("button",{name:"Create database"});
  expect(create.hasAttribute("disabled")).toBe(true);
  await user.click(consent);
  expect(create.hasAttribute("disabled")).toBe(false);
  vi.mocked(api.previewSupabaseConnection).mockResolvedValue({...previous,replacement:true,conflicts:["SUPABASE_URL"],revision:"b".repeat(64)});
  await act(async()=>{ await query.invalidateQueries({queryKey:["supabase-connection-review"]}); });
  await user.click(create);
  expect(submit).not.toHaveBeenCalled();
  query.clear();
});

const app = {id:"prj_app",name:"Live app"};
function renderConnections({status = "running", link}: {status?: SupabaseInstance["status"]; link?:Partial<SupabaseConnection>} = {}) {
  const query = client();
  const instance:SupabaseInstance = {
    id:"sb_demo",name:"My database",version:"v1",apiUrl:"https://db.example.com",studioUrl:"https://studio.example.com",
    status,databasePort:null,error:null,createdAt:new Date().toISOString(),
    settings:{siteUrl:"https://app.example.com",redirectUrls:[]},jobs:[],backups:[],
  };
  const existing: SupabaseConnection = {
    projectId:app.id,projectName:app.name,instanceId:instance.id,instanceName:instance.name,
    apiUrl:instance.apiUrl,urlVariable:"VITE_SUPABASE_URL",keyVariable:"VITE_SUPABASE_ANON_KEY",
    siteUrl:instance.settings.siteUrl,status:"redeploy_required",errorCode:null,serviceStatus:status,
    updatedAt:new Date().toISOString(),...link,
  };
  const catalog = query.getQueryData<SupabaseConnectionCatalog>(["supabase-connections"])!;
  const data = {...catalog, connections:link ? [existing] : []};
  query.setQueryData(["supabase-connections"],data);
  query.setQueryData(["supabase"],{instances:[instance]});
  vi.spyOn(api,"supabaseConnections").mockResolvedValue(data);
  vi.spyOn(api,"supabaseInstances").mockResolvedValue({instances:[instance]});
  const save = vi.spyOn(api,"connectSupabase").mockResolvedValue({connection:existing,redeployRequired:true});
  render(wrap(<SupabaseConnections project={app} startOpen={!link}/>, query));
  return {query,save,existing};
}

it("keeps variable fields focused across review requests and repairs a failed review before saving",async()=>{
  const {query,save}=renderConnections(),user=userEvent.setup();
  await user.click(await screen.findByRole("button",{name:"Review changes"}));
  const field = screen.getByLabelText<HTMLInputElement>("URL variable");
  expect(field.value).toBe("VITE_SUPABASE_URL");
  await waitFor(()=>expect(screen.queryByText("Checking connection…")).toBeNull());
  vi.mocked(api.previewSupabaseConnection).mockRejectedValueOnce(new Error("invalid key"));
  await user.type(field, "-");
  await screen.findByRole("alert");
  expect(document.activeElement).toBe(field);
  expect(screen.getByRole("button",{name:"Connect only"}).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Backspace}_CUSTOM");
  const saveOnly = screen.getByRole("button",{name:"Connect only"});
  expect(saveOnly.hasAttribute("disabled")).toBe(true);
  await waitFor(()=>expect(saveOnly.hasAttribute("disabled")).toBe(false));
  expect(document.activeElement).toBe(field);
  await user.click(saveOnly);
  await waitFor(()=>expect(save).toHaveBeenCalledWith("sb_demo",{
    projectId:app.id,urlVariable:"VITE_SUPABASE_URL_CUSTOM",keyVariable:"VITE_SUPABASE_ANON_KEY",
    replace:false,revision:"a".repeat(64),publish:false,
  }));
  query.clear();
});

it("offers a route to start a paused instance instead of submitting an unusable connection",async()=>{
  const {query}=renderConnections({status:"stopped"});
  expect(await screen.findByRole("link",{name:"View databases"})).toHaveProperty("pathname","/services/sb_demo");
  expect(screen.queryByRole("button",{name:"Connect and update app"})).toBeNull();
  expect(api.previewSupabaseConnection).not.toHaveBeenCalled();
  query.clear();
});

it("requires a fresh review when retrying a prepared production connection",async()=>{
  const {query,save}=renderConnections({link:{}}),user=userEvent.setup();
  await user.click(screen.getByRole("button",{name:"Update app"}));
  const publish=screen.getByRole("button",{name:"Update app and test"});
  expect(publish.hasAttribute("disabled")).toBe(true);
  await waitFor(()=>expect(publish.hasAttribute("disabled")).toBe(false));
  expect(save).not.toHaveBeenCalled();
  await user.click(publish);
  await waitFor(()=>expect(save).toHaveBeenCalledWith("sb_demo", expect.objectContaining({projectId:app.id,revision:"a".repeat(64),publish:true})));
  query.clear();
});

it("cancels the displayed pending receipt only and prevents changing the connection mid-operation",async()=>{
  const cancel=vi.spyOn(api,"cancelSupabaseConnection").mockResolvedValue({cancelled:true});
  const {query}=renderConnections({link:{status:"pending",delivery:{
    id:"delivery_one",phase:"preparing",errorCode:null,deploymentId:null,previousDeploymentId:null,jobId:null,
    updatedAt:new Date().toISOString(),
  }}}),user=userEvent.setup();
  expect(screen.getByRole("button",{name:"Change connection"}).hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByRole("button",{name:"Cancel connection"}));
  await waitFor(()=>expect(cancel).toHaveBeenCalledWith("sb_demo",app.id,"delivery_one"));
  query.clear();
});

it("distinguishes service status, connection progress and stale reviews on the project page", async () => {
  const query = client();
  const key = ["supabase-connections"];
  const catalog = query.getQueryData<SupabaseConnectionCatalog>(key)!;
  const time = new Date().toISOString();
  const connected: SupabaseConnection = {
    projectId: app.id, projectName: app.name, instanceId: "sb_demo", instanceName: "Demo",
    apiUrl: "https://db.example.org", urlVariable: "VITE_SUPABASE_URL", keyVariable: "VITE_SUPABASE_PUBLISHABLE_KEY",
    siteUrl: null, status: "ready", serviceStatus: "running", updatedAt: time,
    verification: { ok: true, checkedAt: time }, errorCode: null,
  };
  const set = (next: Partial<SupabaseConnection>) => act(async () => {
    query.setQueryData(key, { ...catalog, connections: [{ ...connected, ...next }] });
  });
  const button = (name: string) => screen.findByRole("button", { name });
  const load = vi.spyOn(api, "supabaseConnections").mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(catalog);
  render(wrap(<ProjectDatabase project={app} />, query));
  expect(await button("Add database")).toBeTruthy();
  await set({ status: "needs_update", errorCode: "ENV_CHANGED" });
  expect(await button("Review connection")).toBeTruthy();
  await set({ status: "needs_update", errorCode: "KEYS_CHANGED" });
  expect(await button("Update app")).toBeTruthy();
  expect(screen.queryByText("Supabase reachable")).toBeNull();
  await set({ status: "redeploy_required", verification: null });
  expect(await button("Update app")).toBeTruthy();
  for (const [phase, label] of [["preparing", "Connecting"], ["deploying", "Updating app"], ["checking", "Testing"]] as const) {
    await set({ delivery: {
      phase, id: "sbd_demo", errorCode: null, deploymentId: null, previousDeploymentId: null,
      jobId: null, updatedAt: time,
    } });
    expect(await button(label)).toBeTruthy();
  }
  await set({ verification: null });
  expect(await button("Check connection")).toBeTruthy();
  await set({ suggestedSiteUrl: "https://example.org" });
  expect(await button("Review address")).toBeTruthy();
  await set({});
  expect(await button("Supabase reachable")).toBeTruthy();
  await act(async () => { await query.invalidateQueries({ queryKey: key }); });
  const retry = await button("Retry loading database");
  expect(screen.queryByText("Supabase reachable")).toBeNull();
  expect(screen.queryByText("Add database")).toBeNull();
  await userEvent.setup().click(retry);
  expect(await button("Add database")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(3);
  query.clear();
});

it("reviews a public key change from the project without resubmitting the old database after relinking", async () => {
  const query = client(), user = userEvent.setup();
  const key = ["supabase-connections"];
  const catalog = query.getQueryData<SupabaseConnectionCatalog>(key)!;
  const connection: SupabaseConnection = {
    projectId: app.id, projectName: app.name, instanceId: "sb_demo", instanceName: "Demo",
    apiUrl: "https://db.example.org", urlVariable: "VITE_SUPABASE_URL", keyVariable: "VITE_SUPABASE_PUBLISHABLE_KEY",
    siteUrl: null, status: "needs_update", serviceStatus: "running",
    updatedAt: new Date().toISOString(), errorCode: "KEYS_CHANGED",
  };
  const submit = vi.spyOn(api, "connectSupabase");
  query.setQueryData(key, { ...catalog, connections: [connection] });
  query.setQueryData(["supabase"], { instances: [{ id: "sb_demo", name: "Demo", status: "running" }] });
  render(wrap(<ProjectDatabase project={app} />, query));
  await user.click(screen.getByRole("button", { name: "Update app" }));
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "Update app and test" });
  expect(confirm.disabled).toBe(true);
  await waitFor(() => expect(confirm.disabled).toBe(false));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText(/will use the new public Supabase key/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Connection details" })).toBeNull();
  expect(screen.queryByText(connection.apiUrl)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  expect(screen.getByText(connection.apiUrl)).toBeTruthy();
  await act(async () => {
    query.setQueryData(key, { ...catalog, connections: [{ ...connection, instanceId: "sb_other", instanceName: "Other" }] });
  });
  expect(await screen.findByText(/The linked database changed/)).toBeTruthy();
  expect(confirm.disabled).toBe(true);
  await user.click(confirm);
  await act(async () => { query.setQueryData(key, catalog); });
  expect(await screen.findByText("This connection has been removed.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update app and test" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Connect Supabase" })).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
  query.clear();
});

it("uses the reviewed app key names and requires explicit approval before publishing", async () => {
  const { query, save } = renderConnections({ link: {
    status: "needs_update", errorCode: "KEYS_CHANGED", keyVariable: "VITE_SUPABASE_PUBLISHABLE_KEY",
  } });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Update app" }));
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "Update app and test" });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  expect(save).not.toHaveBeenCalled();
  await user.click(confirm);
  await waitFor(() => expect(save).toHaveBeenCalledWith("sb_demo", {
    projectId: app.id, urlVariable: "VITE_SUPABASE_URL", keyVariable: "VITE_SUPABASE_PUBLISHABLE_KEY",
    replace: false, publish: true, revision: "a".repeat(64),
  }));
  query.clear();
});

it("retires an open update form if another tab published and started a check", async () => {
  const { query, save, existing } = renderConnections({ link: {} });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Update app" }));
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Update app and test" });
  await waitFor(() => expect(submit.disabled).toBe(false));
  const key = ["supabase-connections"];
  const catalog = query.getQueryData<SupabaseConnectionCatalog>(key)!;
  await act(async () => {
    query.setQueryData(key, { ...catalog, connections: [{ ...existing, status:"ready", nextStep:"checking" }] });
  });
  expect(await screen.findByText("Testing")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update app and test" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Change connection" }).disabled).toBe(true);
  await act(async () => {
    query.setQueryData(key, { ...catalog, connections: [{ ...existing, status:"ready", nextStep:"verified",
      verification:{ok:true,checkedAt:new Date().toISOString()} }] });
  });
  expect(await screen.findByText("Supabase reachable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update app" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  query.clear();
});

it("retries just the outstanding connection test after publication lost its grant", async () => {
  const { query, save } = renderConnections({ link: { status:"ready", nextStep:"test", delivery:{
    id:"delivery",phase:"failed",errorCode:"ACCESS_EXPIRED",deploymentId:"active",previousDeploymentId:"prior",
    jobId:null,updatedAt:new Date().toISOString(),
  } } });
  const check = vi.spyOn(api, "supabaseCheckConnection").mockResolvedValue({jobId:"test"});
  const user = userEvent.setup();
  expect(screen.getByText(/Only the connection test is missing/)).toBeTruthy();
  expect(screen.getByText("Test pending")).toBeTruthy();
  expect(screen.queryByText("Connection tested")).toBeNull();
  expect(screen.queryByRole("button", { name:"Update app" })).toBeNull();
  await user.click(screen.getByRole("button", {name:"Test connection"}));
  await waitFor(() => expect(check).toHaveBeenCalledWith("sb_demo",app.id));
  expect(save).not.toHaveBeenCalled();
  query.clear();
});

it("starts in prepare mode for an existing database and requires an explicit switch to publish", async () => {
  const { query, save } = renderConnections();
  const user = userEvent.setup();
  expect((await screen.findByRole("radio", { name:"Prepare for the next publication" })).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("button", {name:"Connect and update app"})).toBeNull();
  await user.click(screen.getByRole("radio", { name:"Publish and test now" }));
  const publish = screen.getByRole<HTMLButtonElement>("button", {name:"Connect and update app"});
  await waitFor(() => expect(publish.disabled).toBe(false));
  expect(save).not.toHaveBeenCalled();
  await user.click(publish);
  await waitFor(() => expect(save).toHaveBeenCalledWith("sb_demo", expect.objectContaining({publish:true})));
  query.clear();
});

it("can publish from Change connection with an already prepared instance", async () => {
  const { query, save } = renderConnections({ link: {} });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Change connection" }));
  await user.click(await screen.findByRole("radio", { name:"Publish and test now" }));
  const publish = screen.getByRole<HTMLButtonElement>("button", { name:"Connect and update app" });
  await waitFor(() => expect(publish.disabled).toBe(false));
  await user.click(publish);
  await waitFor(() => expect(save).toHaveBeenCalledWith("sb_demo", expect.objectContaining({ publish:true })));
  query.clear();
});
