import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, CornerDownLeft, FolderKanban, Search, Settings2, type LucideIcon } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { Project } from '@/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { WorkspaceIcon, type WorkspaceSymbol } from './WorkspaceIcon';
import type { settingsDestinations } from './settings/sections';
import { ProjectMark } from './ProjectMark';

// Both route changes and closing the search dialog can restore keyboard focus.
export function focusWorkspaceContent() {
  const main = document.getElementById('main-content');
  const target = main?.querySelector<HTMLElement>('[data-route-focus]');
  (target ?? main)?.focus({ preventScroll: true });
}

export interface Destination {
  label: string;
  to: string;
  icon: LucideIcon;
  symbol?: WorkspaceSymbol;
  keywords?: string;
  detail?: string;
  searchOnly?: boolean;
}

interface Result extends Destination {
  section: string;
  projectId?: string;
}

export function searchDestinations(
  query: string, projects: Project[], pages: Destination[], settings: ReturnType<typeof settingsDestinations>,
  labels: { projects: string; workspace: string; settings: string },
): Result[] {
  const term = query.trim().toLowerCase();
  const match = (value?: string) => value?.toLowerCase().includes(term);
  const results: Result[] = [];
  for (const project of projects) {
    const domain = project.domains?.find(item => match(item.hostname));
    if (!match(project.name) && !domain && !match(project.repositoryUrl)) continue;
    const detail = domain?.hostname ?? project.repositoryUrl?.replace(/^https?:\/\//, '');
    results.push({ label: project.name, projectId: project.id, icon: FolderKanban, section: labels.projects, detail, to: `/projects/${encodeURIComponent(project.id)}` });
  }
  const shortcuts = pages
    .filter(item => term ? match(item.label) || match(item.keywords) || match(item.detail) : !item.searchOnly)
    .map(item => ({ ...item, section: labels.workspace }));
  const sections = settings.filter(({ label, keywords }) => match(label) || match(keywords))
    .map(({ to, label, key }) => ({ to, label, symbol: key, icon: Settings2, section: labels.settings }));
  return term ? [...results, ...shortcuts, ...sections] : [...shortcuts, ...results.slice(0, 5), ...sections];
}

export function WorkspaceSearch({ open, onOpenChange, pages, projects, settings }: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  pages: Destination[];
  projects: Project[];
  settings: ReturnType<typeof settingsDestinations>;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const previous = useRef<HTMLElement | null>(null);
  const selected = useRef<HTMLDivElement>(null);
  const labels = { projects: t('Projects', 'Projekte'), workspace: t('Workspace', 'Arbeitsbereich'), settings: t('Settings', 'Einstellungen') };
  const items = open ? searchDestinations(query, projects, pages, settings, labels) : [];
  const active = Math.min(index, items.length - 1);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey
        || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (!open && (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
        || (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))))) return;
      event.preventDefault();
      onOpenChange(!open);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) { setQuery(''); setIndex(0); }
    else selected.current?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
  }, [active, query, open]);

  function choose(item: Destination) {
    previous.current = null;
    onOpenChange(false);
    navigate(item.to);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[min(16dvh,8rem)] max-h-[min(75dvh,32rem)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl"
        onOpenAutoFocus={() => { previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (previous.current) previous.current.focus({ preventScroll: true });
          else if (!document.querySelector('[role="alertdialog"], [role="dialog"][data-state="open"]')) {
            focusWorkspaceContent();
          }
        }}
      >
        <div className="relative flex items-center border-b px-4 py-2.5 pr-14 focus-within:border-ring/60">
          <DialogTitle className="sr-only">{t('Quick search', 'Schnellsuche')}</DialogTitle>
          <DialogDescription className="sr-only">{t('Search projects, domains, services and pages.', 'Suche nach Projekten, Domains, Diensten und Seiten.')}</DialogDescription>
          <Search className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Input
            role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            aria-label={t('Search workspace', 'Arbeitsbereich durchsuchen')}
            placeholder={t('Projects, domains, services…', 'Projekte, Domains, Dienste…')}
            autoComplete="off" spellCheck={false}
            className="border-0 bg-transparent shadow-none focus-visible:ring-0 md:text-base"
            value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !items.length) return;
              if (event.key === 'Enter') { event.preventDefault(); choose(items[active]!); }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
              }
            }}
          />
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-2">
          <div id={listId} role="listbox" aria-label={t('Results', 'Treffer')}>
            {items.map((item, i) => {
              const { label, detail, section, icon: Icon, to } = item;
              return (
                <div role="presentation" key={to}>
                  {items[i - 1]?.section !== section && <div aria-hidden="true" className="px-3 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">{section}</div>}
                  <div
                    role="option" aria-selected={i === active} id={`${listId}-${i}`} ref={i === active ? selected : undefined}
                    onClick={() => choose(item)}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted aria-selected:bg-accent aria-selected:text-accent-foreground"
                  >
                    {item.projectId ? <ProjectMark id={item.projectId} className="size-6 rounded-lg" />
                      : item.symbol ? <WorkspaceIcon name={item.symbol} className="size-6" />
                      : <Icon className="mx-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                    <span className="min-w-0 flex-1 truncate font-medium"><span className="sr-only">{section} </span>{label}</span>
                    {detail && <span className="max-w-[42%] truncate text-xs text-muted-foreground">{detail}</span>}
                    {i === active && <CornerDownLeft className="size-3.5 shrink-0" aria-hidden="true" />}
                  </div>
                </div>
              );
            })}
          </div>
          {!items.length && <p role="status" className="p-8 text-center text-muted-foreground">{t('No matching projects or pages.', 'Keine passenden Projekte oder Seiten.')}</p>}
        </div>
        <div aria-hidden="true" className="hidden items-center gap-1 border-t bg-muted/40 px-5 py-3 text-xs text-muted-foreground sm:flex">
          <ArrowUp className="size-3.5" /><ArrowDown className="size-3.5" /> {t('Select', 'Auswählen')}
          <CornerDownLeft className="ml-4 size-3.5" /> {t('Open', 'Öffnen')}
          <kbd className="ml-auto">Esc</kbd> {t('Close', 'Schließen')}
        </div>
      </DialogContent>
    </Dialog>
  );
}
