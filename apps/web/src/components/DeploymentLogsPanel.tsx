import { TechnicalDetails, useExpertMode } from './ExpertMode';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  WrapText,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, streamDeploymentLogs } from '../api/client';
import type { Deployment } from '../types';
import { activeDeploymentStates } from '../utils/deployment';
import { cn } from '@/lib/utils';
import { Button } from './ui';
import { Badge } from './ui/badge';
import {
  Card,
  CardFooter,
  CardHeader,
  CardTitle,
} from './ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { useI18n } from '@/i18n';

export function DeploymentLogsPanel({ deployment }: { deployment?: Deployment }) {
  // A new route must never briefly render the previous deployment's stream.
  return <DeploymentOutput key={deployment?.id} deployment={deployment} />;
}

function DeploymentOutput({ deployment }: { deployment: Deployment | undefined }) {
  const { t } = useI18n();
  const { expert } = useExpertMode();
  const client = useQueryClient();
  const [streamedLines, setStreamedLines] = useState<Array<{ id?: number; line: string }>>([]);
  const [following, setFollowing] = useState(true);
  const [pages, setPages] = useState([0]);
  const after = pages.at(-1) ?? 0;
  const [wrapLines, setWrapLines] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamRevision, setStreamRevision] = useState(0);
  const viewportRef = useRef<HTMLDivElement>(null);
  const streamCursor = useRef(0);
  const active = Boolean(deployment && activeDeploymentStates.has(deployment.status));
  const logs = useQuery({
    // The final status can arrive before the last SSE event. Fetch an
    // authoritative archive page even when the live snapshot is fresh.
    queryKey: ['deployment-logs', deployment?.id, active ? 'live' : 'archive', after],
    queryFn: () => api.deploymentLogs(deployment!.id, after),
    enabled: Boolean(deployment?.id),
    refetchInterval: false,
  });

  useEffect(() => {
    if (logs.isSuccess) streamCursor.current = Math.max(streamCursor.current, logs.data.lastId);
  }, [logs.data?.lastId, logs.isSuccess]);

  useEffect(() => {
    if (!deployment?.id || !active || !logs.isSuccess) return undefined;
    setStreamError(false);
    return streamDeploymentLogs(
      deployment.id,
      (line, logId) => {
        if (logId && logId <= streamCursor.current) return;
        if (logId) streamCursor.current = logId;
        setStreamError(false);
        setStreamedLines((current) => [...current.slice(-499), { id: logId, line }]);
      },
      () => setStreamError(true),
      streamCursor.current,
    );
  }, [deployment?.id, active, logs.isSuccess, logs.data?.lastId, streamRevision]);

  const content = [
    logs.data?.content,
    ...(active ? streamedLines : [])
      .filter((entry) => !entry.id || entry.id > (logs.data?.lastId ?? 0))
      .map((entry) => entry.line),
  ].filter(Boolean).join('\n');
  const paged = !active && (after > 0 || logs.data?.hasMore);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !logs.isSuccess) return;
    if (active && following) viewport.scrollTop = viewport.scrollHeight;
  }, [active, following, streamedLines, wrapLines, logs.data, logs.isSuccess]);

  useEffect(() => {
    if (!active && viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [active, after]);

  async function copyLogs() {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      toast.success(paged ? t('Log page copied', 'Log-Seite kopiert') : t('Build logs copied', 'Build-Logs kopiert'));
    } catch {
      toast.error(t('Build logs could not be copied', 'Build-Logs konnten nicht kopiert werden'));
    }
  }

  const terminal = (
    <Card aria-labelledby="deployment-logs-title" className="w-full min-w-0 max-w-full gap-0 overflow-hidden bg-terminal py-0 text-terminal-foreground">
      <CardHeader className="flex min-h-13 flex-wrap items-center justify-between gap-2 border-b border-terminal-foreground/15 px-4 py-3">
        <CardTitle><h2 id="deployment-logs-title">{t('Build output', 'Protokoll der Veröffentlichung')}</h2></CardTitle>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className={cn('text-terminal-foreground/75 hover:bg-white/10 hover:text-white', wrapLines && 'bg-white/10 text-white')}
                onClick={() => setWrapLines((value) => !value)}
                aria-pressed={wrapLines}
                aria-label={wrapLines ? t('Disable line wrapping', 'Zeilenumbruch deaktivieren') : t('Enable line wrapping', 'Zeilenumbruch aktivieren')}
              >
                <WrapText aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{wrapLines ? t('Line wrapping off', 'Zeilenumbruch aus') : t('Wrap lines', 'Zeilen umbrechen')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-terminal-foreground/75 hover:bg-white/10 hover:text-white"
                onClick={copyLogs}
                disabled={!content}
                aria-label={paged ? t('Copy this page', 'Diese Seite kopieren') : t('Copy logs', 'Logs kopieren')}
              >
                <Copy aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{paged ? t('Copy this page', 'Diese Seite kopieren') : t('Copy logs', 'Logs kopieren')}</TooltipContent>
          </Tooltip>
          <Badge
            variant="outline"
            className={cn(
              'ml-1 border-terminal-foreground/20 bg-terminal font-mono text-[0.65rem] text-terminal-foreground/80',
              active && 'border-terminal-foreground/25 bg-terminal-foreground/10 text-terminal-foreground',
            )}
          >
            <span className={cn('size-1.5 rounded-full bg-current', active && !streamError && 'status-pulse')} aria-hidden="true" />
            {active ? streamError ? 'OFFLINE' : 'LIVE' : t('ARCHIVE', 'ARCHIV')}
          </Badge>
        </div>
      </CardHeader>

      <div
        ref={viewportRef}
        className={cn("terminal-scrollbar relative w-full min-w-0 max-w-full overflow-x-auto overflow-y-auto px-4 py-4 font-mono text-xs leading-6 text-terminal-foreground/90",
          (active || content) && "h-[clamp(15rem,55svh,32rem)]")}
        role="region"
        aria-label={t('Deployment logs', 'Deployment-Logs')}
        tabIndex={0}
        onScroll={(event) => {
          if (!active) return;
          const element = event.currentTarget;
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
          setFollowing(atBottom);
        }}
      >
        {!deployment ? (
          <p className="text-terminal-foreground/70">{t('No logs are available for this deployment.', 'Für dieses Deployment sind keine Logs verfügbar.')}</p>
        ) : logs.isLoading ? (
          <p className="flex items-center gap-2 text-terminal-foreground/70"><LoaderCircle className="size-3.5 animate-spin" /> {t('Loading logs …', 'Logs werden geladen …')}</p>
        ) : logs.isError ? (
          <div className="flex flex-col items-start gap-3 text-terminal-foreground">
            <span>{logs.error instanceof Error ? logs.error.message : t('Logs could not be loaded.', 'Logs konnten nicht geladen werden.')}</span>
            <Button variant="outline" size="sm" className="border-white/15 bg-white/5 text-white hover:bg-white/10" onClick={() => logs.refetch()}>
              <RefreshCw /> {t('Load again', 'Erneut laden')}
            </Button>
          </div>
        ) : content ? (
          <pre className={cn('m-0 min-w-max font-inherit', wrapLines && 'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]')}>{content}</pre>
        ) : (
          <p className="text-terminal-foreground/70">{after ? t('End of output.', 'Ende der Ausgabe.') : active ? t('No output yet.', 'Noch keine Ausgabe.') : t('No further details are available.', 'Es liegen keine weiteren Details vor.')}</p>
        )}
      </div>

      <CardFooter className="min-h-12 justify-between gap-2 border-terminal-foreground/15 bg-terminal px-4 py-2 text-xs text-terminal-foreground/75">
        {paged ? (
          <>
            <Button variant="ghost" size="sm" disabled={pages.length === 1 || logs.isFetching} onClick={() => setPages(current => current.slice(0, -1))}>
              <ChevronLeft data-icon="inline-start" /> {t('Previous', 'Zurück')}
            </Button>
            <span role="status">{t('Page {number}', 'Seite {number}', { number: pages.length })}</span>
            <Button variant="ghost" size="sm" disabled={!logs.data?.hasMore || logs.isFetching} onClick={() => {
              if (logs.data?.hasMore) setPages(current => [...current, logs.data.lastId]);
            }}>
              {t('Next', 'Weiter')} <ChevronRight data-icon="inline-end" />
            </Button>
          </>
        ) : (
          <>
            <span className="font-mono">{deployment ? deployment.id.slice(0, 12) : t('No deployment', 'Kein Deployment')}</span>
            {!active && content && (
              <span className="tabular-nums">{content.includes('\n')
                ? t('{count} lines', '{count} Zeilen', { count: content.split('\n').length })
                : t('1 line', '1 Zeile')}</span>
            )}
            {active && streamError && (
              <button className="text-left text-terminal-foreground underline underline-offset-2" type="button" onClick={() => { setStreamError(false); setStreamRevision(value => value + 1); }}>
                {t('Stream interrupted · reconnect', 'Stream unterbrochen · neu verbinden')}
              </button>
            )}
            {active && !streamError && (
              <Button variant="ghost" size="sm" aria-pressed={following} onClick={() => setFollowing(value => !value)}>
                {following ? <Pause data-icon="inline-start" /> : <Play data-icon="inline-start" />}
                {following ? t('Pause scrolling', 'Scrollen pausieren') : t('Follow live', 'Live folgen')}
              </Button>
            )}
          </>
        )}
      </CardFooter>
    </Card>
  );
  if (expert || deployment?.status !== 'failed' || !logs.isSuccess) return terminal;
  // Summarize only the first page of the same sanitized output. Browsing
  // later pages must not replace the error with unrelated messages.
  const first = after === 0 ? content : client.getQueryData<{content:string}>(['deployment-logs', deployment.id, 'archive', 0])?.content;
  const cause = first?.split('\n').map(line => line.trim()).find(line =>
    /\b(error|err!|failed|fatal|exception|fehler|fehlgeschlagen|abgebrochen|timeout|zeitlimit)\b/i.test(line) &&
    !/\b(0 errors?|no errors?|without errors?)\b/i.test(line));
  return (
    <Card className="min-w-0 gap-3 px-5 text-sm">
      {cause ? <>
        <h2 className="font-medium">{t('First error in the log', 'Erster Fehler im Protokoll')}</h2>
        <p className="font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{cause.length > 300 ? cause.slice(0, 300) + '…' : cause}</p>
      </> : !content && !paged ? (
        <p className="text-muted-foreground" role="status">{t('No further details are available.', 'Es liegen keine weiteren Details vor.')}</p>
      ) : null}
      {(content || paged) && (
        <TechnicalDetails title={t('View full log', 'Gesamtes Protokoll ansehen')} lazy>
          {terminal}
        </TechnicalDetails>
      )}
    </Card>
  );
}
