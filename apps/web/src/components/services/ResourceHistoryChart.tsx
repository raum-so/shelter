import { useId, useState, type PointerEvent } from "react";
import { Activity } from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { ServerMetricsHistoryPoint, ServerMetricsRange } from "@/types";
import { clampPercent, formatMetricPercent } from "@/utils/server-metrics";

const rangeHours = { "1h": 1, "6h": 6, "24h": 24 };

export function ResourceHistoryChart({
  history,
  range,
  intervalSeconds,
}: {
  history: ServerMetricsHistoryPoint[];
  range: ServerMetricsRange;
  intervalSeconds: number;
}) {
  const { t, locale } = useI18n();
  const [cursor, setCursor] = useState<number | null>(null);
  const fillId = useId();
  if (history.length < 2) {
    return (
      <Empty className="min-h-64">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Activity /></EmptyMedia>
          <EmptyTitle>{t("Waiting for another sample", "Warten auf den nächsten Messpunkt")}</EmptyTitle>
          <EmptyDescription>
            {t("The chart appears after two measurements.", "Der Verlauf erscheint nach zwei Messungen.")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const timestamps = history.map(point => Date.parse(point.sampledAt));
  const first = timestamps[0]!;
  const last = timestamps.at(-1)!;
  const span = Math.max(last - first, 1);
  // The endpoint returns at most 180 time buckets. Leave outages visible,
  // accounting for jitter in the last sample within each bucket.
  const gap = Math.max(intervalSeconds * 1000, rangeHours[range] * 3_600_000 / 180) * 2.5;
  const offsets = timestamps.map(time => (time - first) / span * 100);
  const starts = timestamps.map((time, index) => !index || time - timestamps[index - 1]! > gap);
  const nearest = (time: number) => timestamps.reduce((best, value, index) =>
    Math.abs(value - time) < Math.abs(timestamps[best]! - time) ? index : best, 0);
  const active = cursor === null ? timestamps.length - 1 : nearest(cursor);
  const selected = history[active]!;
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    ...(span < 240_000 && { second: "2-digit" }),
  });
  const load = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const loads = history.map(point => point.loadOne);
  const loadLabel = t("Load", "Last");
  const selectedTime = new Intl.DateTimeFormat(locale, {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    ...(range === "24h" && { day: "numeric", month: "short" }),
  }).format(timestamps[active]);
  const percent = (n: number) => formatMetricPercent(n, locale);
  const series = [
    { label: "CPU", key: "cpuUsagePercent", color: "var(--chart-3)", dash: undefined },
    { label: t("Memory", "RAM"), key: "memoryUsagePercent", color: "var(--chart-1)", dash: "6 4" },
    { label: t("Storage", "Speicher"), key: "storageUsagePercent", color: "var(--chart-5)", dash: "2 4" },
  ] as const;
  const lines = series.map(line => {
    const values = history.map(point => point[line.key]);
    const path = values.map((value, i) => {
      const point = offsets[i]!.toFixed(3) + "," + (100 - clampPercent(value)).toFixed(2);
      if (!starts[i]) return "L" + point;
      // A round zero-length stroke keeps a lone sample visible between outages.
      return "M" + point + (i === values.length - 1 || starts[i + 1] ? "L" + point : "");
    }).join(" ");
    return { ...line, path, min: Math.min(...values), max: Math.max(...values) };
  });
  const inspect = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width > 0) setCursor(first + (event.clientX - rect.left) / rect.width * span);
  };
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{t("{count} samples", "{count} Messpunkte", { count: history.length })}</span>
        <time dateTime={selected.sampledAt} className="font-mono tabular-nums text-foreground">{selectedTime}</time>
      </div>
      <div className="mr-3 ml-10 pt-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label={t("Inspect resource history", "Ressourcenverlauf untersuchen")}
          aria-valuemin={1}
          aria-valuemax={history.length}
          aria-valuenow={active + 1}
          aria-valuetext={[selectedTime, ...lines.map(line => line.label + " " + percent(selected[line.key])), loadLabel + " " + load.format(selected.loadOne)].join(", ")}
          className="relative h-44 cursor-crosshair touch-pan-y rounded-xs outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:h-52"
          onPointerDown={inspect}
          onPointerMove={inspect}
          onPointerLeave={event => {
            if (event.pointerType === "mouse" && !event.currentTarget.matches(":focus-visible")) setCursor(null);
          }}
          onBlur={() => setCursor(null)}
          onKeyDown={event => {
            const change: Record<string, number> = {
              ArrowLeft: active - 1, ArrowRight: active + 1,
              ArrowUp: active + 1, ArrowDown: active - 1,
              Home: 0, End: history.length - 1,
              PageUp: active + 10, PageDown: active - 10,
            };
            const next = change[event.key];
            if (next === undefined) return;
            event.preventDefault();
            setCursor(timestamps[Math.max(0, Math.min(next, history.length - 1))]!);
          }}
        >
          {[0, 25, 50, 75, 100].map(level => (
            <div key={level} aria-hidden="true" className="absolute inset-x-0 border-t border-dashed" style={{ bottom: level + "%" }}>
              <span className="absolute right-full mr-2 -translate-y-1/2 font-mono text-[0.65rem] tabular-nums text-muted-foreground">{level}%</span>
            </div>
          ))}
          <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            <defs>
              <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-3)" stopOpacity="0.15" />
                <stop offset="100%" stopColor="var(--chart-3)" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            {!starts.includes(true, 1) && (
              <path d={lines[0]!.path + " L100,100 L0,100 Z"} fill={"url(#" + fillId + ")"} />
            )}
            {lines.map(line => (
              <path key={line.key} d={line.path} stroke={line.color} strokeDasharray={line.dash} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <span aria-hidden="true" className="absolute inset-y-0 border-l border-foreground/30" style={{ left: offsets[active] + "%" }} />
          {lines.map(line => (
            <span key={line.key} aria-hidden="true" className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card" style={{
              left: offsets[active] + "%", top: 100 - clampPercent(selected[line.key]) + "%", background: line.color,
            }} />
          ))}
        </div>
        <div className="mt-3 flex justify-between font-mono text-[0.65rem] tabular-nums text-muted-foreground">
          {[0, 1, 2, 3, 4].map(tick => (
            <span key={tick} className={cn(tick % 2 === 1 && "hidden sm:inline")}>{time.format(first + span * tick / 4)}</span>
          ))}
        </div>
      </div>
      <Table aria-label={t("Resource utilization", "Ressourcenauslastung")} className="text-xs tabular-nums sm:text-sm">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">{t("Resource", "Ressource")}</TableHead>
            <TableHead className="px-1 text-right">{t("Low", "Min.")}</TableHead>
            <TableHead className="px-1 text-right">{t("Peak", "Max.")}</TableHead>
            <TableHead className="pr-0 text-right">{cursor === null ? t("Latest", "Zuletzt") : t("Selected", "Auswahl")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map(line => (
            <TableRow key={line.key}>
              <TableHead scope="row" className="pl-0">
                <span className="inline-flex items-center gap-1.5">
                  <svg width="16" height="4" aria-hidden="true">
                    <line x1="1" x2="15" y1="2" y2="2" stroke={line.color} strokeDasharray={line.dash} strokeLinecap="round" strokeWidth="2" />
                  </svg>
                  {line.label}
                </span>
              </TableHead>
              <TableCell className="px-1 text-right text-muted-foreground">{percent(line.min)}</TableCell>
              <TableCell className="px-1 text-right text-muted-foreground">{percent(line.max)}</TableCell>
              <TableCell className="pr-0 text-right font-medium">{percent(selected[line.key])}</TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableHead scope="row" className="pl-0">
              <span className="inline-flex items-center gap-1.5">
                <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
                {loadLabel}
              </span>
            </TableHead>
            <TableCell className="px-1 text-right text-muted-foreground">{load.format(Math.min(...loads))}</TableCell>
            <TableCell className="px-1 text-right text-muted-foreground">{load.format(Math.max(...loads))}</TableCell>
            <TableCell className="pr-0 text-right font-medium">{load.format(selected.loadOne)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}
