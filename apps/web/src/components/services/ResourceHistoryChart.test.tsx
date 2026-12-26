// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@/i18n";
import type { ServerMetricsHistoryPoint } from "@/types";
import { ResourceHistoryChart } from "./ResourceHistoryChart";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function point(seconds: number, cpuUsagePercent: number): ServerMetricsHistoryPoint {
  return {
    sampledAt: new Date(seconds * 1000).toISOString(),
    cpuUsagePercent,
    memoryUsagePercent: 43.5,
    storageUsagePercent: 71,
    loadOne: 1.5,
    applicationNetworkReceiveBytesPerSecond: 100,
    applicationNetworkTransmitBytesPerSecond: 200,
  };
}

function chart(history: ServerMetricsHistoryPoint[]) {
  return (
    <I18nProvider>
      <ResourceHistoryChart range="1h" history={history} intervalSeconds={15} />
    </I18nProvider>
  );
}

it("lets keyboard users inspect historical measurements and retains the selected time on refresh", () => {
  const view = render(chart([point(10, 0), point(30, 65), point(45, 28)]));
  const graph = screen.getByRole("slider", { name: "Inspect resource history" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 28%");
  const row = screen.getByRole("row", { name: /^CPU/ });
  expect(within(row).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["0%", "65%", "28%"]);
  fireEvent.keyDown(graph, { key: "Home" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 0%");
  fireEvent.keyDown(graph, { key: "ArrowRight" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 65%");
  view.rerender(chart([point(30, 65), point(45, 28), point(60, 33)]));
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 65%");
  fireEvent.keyDown(graph, { key: "End" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 33%");
});

it("selects the nearest timestamp across a collection gap and handles insufficient history", () => {
  const view = render(chart([point(10, 12)]));
  expect(screen.queryByRole("slider")).toBeNull();
  view.rerender(chart([point(10, 12), point(30, 54), point(810, 24), point(830, 8)]));
  const graph = screen.getByRole("slider");
  vi.spyOn(graph, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 100, 100));
  fireEvent.pointerDown(graph, { clientX: 110, pointerType: "touch" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 54%");
  fireEvent.pointerMove(graph, { clientX: 190, pointerType: "touch" });
  expect(graph.getAttribute("aria-valuetext")).toContain("CPU 24%");
});
