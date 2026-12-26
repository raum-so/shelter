// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { api } from "@/api/client";
import { I18nProvider } from "@/i18n";
import { StudioLaunchPage } from "./StudioLaunchPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("requests a Studio session once per attempt and keeps the launch state on retry", async () => {
  const launch = vi.spyOn(api, "supabaseStudio").mockRejectedValue(new Error("offline"));
  const user = userEvent.setup();
  render(
    <StrictMode>
      <MemoryRouter initialEntries={["/studio/demo/launch?state=synthetic"]}>
        <I18nProvider>
          <Routes>
            <Route path="/studio/:id/launch" element={<StudioLaunchPage />} />
          </Routes>
        </I18nProvider>
      </MemoryRouter>
    </StrictMode>,
  );
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch).toHaveBeenCalledWith("demo", "synthetic");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  expect(launch).toHaveBeenLastCalledWith("demo", "synthetic");
});
