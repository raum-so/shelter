import type { ReactNode } from 'react';
import { Database, RotateCw, TextCursorInput } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export interface ServiceQuery {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

export function ProjectServiceRow({
  service,
  query,
  name,
  children,
}: {
  service: 'database' | 'model';
  query?: ServiceQuery;
  name?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const database = service === 'database';
  const Icon = database ? Database : TextCursorInput;
  const label = database ? t('Database', 'Datenbank') : t('AI model', 'KI-Modell');

  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t pt-3">
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="grid min-w-0">
          <span className="truncate">{name ?? label}</span>
          {query?.isError && (
            <span className="text-xs text-muted-foreground" role="status">
              {t('Could not load status', 'Status nicht verfügbar')}
            </span>
          )}
        </span>
      </span>
      {query?.isPending ? (
        <div role="status">
          <span className="sr-only">
            {database ? t('Loading database', 'Datenbank wird geladen') : t('Loading AI models', 'KI-Modelle werden geladen')}
          </span>
          <Skeleton className="h-8 w-28" />
        </div>
      ) : query?.isError ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          aria-label={database
            ? t('Retry loading database', 'Erneut versuchen – Datenbank')
            : t('Retry loading AI models', 'Erneut versuchen – KI-Modelle')}
          onClick={() => void query.refetch()}
        >
          <RotateCw data-icon="inline-start" />
          {t('Retry', 'Erneut versuchen')}
        </Button>
      ) : children}
    </div>
  );
}
