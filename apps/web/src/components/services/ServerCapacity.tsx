import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, Cpu, HardDrive, MemoryStick } from "lucide-react";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { clampPercent, formatBytes, formatMetricPercent } from "@/utils/server-metrics";

export function ServerCapacity() {
  const { t, locale } = useI18n();
  const metrics = useQuery({
    queryKey: ["server-metrics", "1h"],
    queryFn: () => api.serverMetrics("1h"),
    staleTime: 5_000,
    refetchInterval: (query) =>
      Math.max(10_000, (query.state.data?.intervalSeconds ?? 15) * 1_000),
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const data = metrics.data;
  const age = data?.sampledAt ? Date.now() - Date.parse(data.sampledAt) : NaN;
  const current =
    !metrics.isError &&
    age >= -30_000 &&
    age <= Math.max(60_000, (data?.intervalSeconds ?? 15) * 6_000)
      ? data?.current
      : null;
  const available = (free: number, total: number) =>
    total > 0 && free >= 0 ? clampPercent(100 * free / total) : null;
  const items = current ? [
    {
      icon: MemoryStick,
      name: t("RAM available", "RAM verfügbar"),
      value: formatBytes(current.memory.availableBytes, locale),
      percent: available(current.memory.availableBytes, current.memory.totalBytes),
    },
    {
      icon: HardDrive,
      name: t("Storage free", "Speicher frei"),
      value: formatBytes(current.storage.availableBytes, locale),
      percent: available(current.storage.availableBytes, current.storage.totalBytes),
    },
    {
      icon: Cpu,
      name: t("CPU usage", "CPU-Auslastung"),
      value: formatMetricPercent(current.cpu.usagePercent, locale),
      percent: clampPercent(current.cpu.usagePercent),
    },
  ] : [];
  return (
    <section aria-label={t("Server capacity", "Serverkapazität")}>
      <Card size="sm">
        <CardContent className="flex flex-col gap-3 sm:px-5 sm:py-1 md:flex-row md:items-center md:justify-between md:gap-8">
          {metrics.isPending ? (
            <div role="status" className="grid flex-1 grid-cols-3 gap-4">
              <span className="sr-only">{t("Loading server capacity…", "Serverkapazität wird geladen…")}</span>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          ) : current ? (
            <dl className="grid flex-1 grid-cols-3 gap-3 sm:gap-6 lg:gap-8">
              {items.map(({ name, value, percent, icon: Icon }) => (
                <div key={name} className="flex min-w-0 flex-col gap-1">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    <Icon className="hidden size-3.5 shrink-0 sm:block" aria-hidden="true" />
                    {name}
                  </dt>
                  <dd className="mt-auto flex flex-col gap-2 text-base font-semibold tracking-tight tabular-nums">
                    {value}
                    {percent !== null && <Progress aria-label={name} value={percent} aria-valuetext={value} />}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="status" className="text-muted-foreground">
                {t("Current server capacity is unavailable.", "Aktuelle Serverkapazität ist nicht verfügbar.")}
              </p>
              <Button variant="outline" size="sm" disabled={metrics.isFetching} onClick={() => metrics.refetch()}>
                {t("Refresh", "Aktualisieren")}
              </Button>
            </div>
          )}
          <Button asChild variant="ghost" size="sm" className="self-end md:self-center">
            <Link to="/server">
              {t("Server details", "Serverdetails")}
              <ArrowUpRight data-icon="inline-end" />
            </Link>
          </Button>
        </CardContent>
      </Card>
    </section>
  );
}
