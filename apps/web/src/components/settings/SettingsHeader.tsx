import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useMatch } from 'react-router-dom';
import { Check, ListChecks, Menu } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Button, PageIntro } from '@/components/ui';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

import { sectionLabels, settingsDestinations, type SettingsSection } from './sections';

export type { SettingsSection } from './sections';

export function SettingsHeader({
  section,
  status,
}: {
  section: SettingsSection;
  status?: ReactNode;
}) {
  const { t } = useI18n();
  const setup = useMatch('/setup/:step');
  const activeItem = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const active = activeItem.current;
    const navigation = active?.parentElement;
    if (!active || !navigation) return;
    const reveal = () => {
      const item = active.getBoundingClientRect(), viewport = navigation.getBoundingClientRect();
      // Keep the selected section visible without moving the page, including
      // width changes after fonts or asynchronously loaded content arrive.
      if (item.right > viewport.right) navigation.scrollLeft += item.right - viewport.right + 16;
      else if (item.left < viewport.left) navigation.scrollLeft += item.left - viewport.left - 16;
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal);
    observer?.observe(navigation);
    observer?.observe(active);
    reveal();
    return () => observer?.disconnect();
  }, [section, t]);
  const labels = sectionLabels(t);
  const copy = {
    smtp: {title: labels.smtp, description:t('Configure one secure mail server for this installation and its services.','Konfiguriere einen sicheren Mailserver für diese Installation und ihre Dienste.')},
    builds: { title: labels.builds, description: t('Limit memory for new builds.', 'Begrenze den Arbeitsspeicher für neue Builds.') },
    updates: { title: labels.updates, description: t('Check your installed version and update Shelter from a verified release.', 'Prüfe deine installierte Version und aktualisiere Shelter mit einem verifizierten Release.') },
    branding: { title: labels.branding, description: t('Customize the name, logos, colors and links shown across this installation.', 'Passe Namen, Logos, Farben und Links für diese Installation an.') },
    cloudflare: {
      title: labels.cloudflare, description: t(
        'Manage Cloudflare access, your tunnel, and this panel’s domain.',
        'Verwalte den Cloudflare-Zugang, deinen Tunnel und die Domain dieses Panels.',
      ),
    },
    github: {
      title: labels.github, description: t(
        'Connect repositories securely and deploy new commits automatically.',
        'Verbinde dein Repository und veröffentliche neue Änderungen automatisch.',
      ),
    },
    api: {
      title: labels.api, description: t(
        'Connect Codex and other AI assistants. Manage access for automations and the CLI.',
        'Verbinde Codex und andere KI-Assistenten. Verwalte den Zugriff für Automationen und die CLI.',
      ),
    },
    security: {
      title: labels.security, description: t(
        'Protect administrative access to this Shelter workspace.',
        'Schütze den administrativen Zugang zu diesem Shelter-Workspace.',
      ),
    },
  } satisfies Record<SettingsSection, { title: string; description: string }>;

  const items = settingsDestinations(t);

  if (setup) {
    const protection = setup.params.step === 'protection';
    return (
      <PageIntro
        mark={<WorkspaceIcon name={protection ? 'security' : 'setup'} className="size-11 sm:size-13" />}
        title={protection ? t('Protect your panel', 'Panel schützen') : copy[section].title}
        description={protection
          ? t('Review the Cloudflare Access policy for the panel hostname before confirming it.', 'Prüfe die Cloudflare-Access-Richtlinie für den Panel-Hostnamen, bevor du sie bestätigst.')
          : copy[section].description}
        actions={status}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageIntro
        mark={<WorkspaceIcon name={section} className="size-11 sm:size-13" />}
        eyebrow={t('Settings', 'Einstellungen')}
        title={copy[section].title}
        description={copy[section].description}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {status}
            <Button asChild variant="outline" size="sm">
              <Link to="/setup"><ListChecks data-icon="inline-start" />{t('Setup guide', 'Einrichtung')}</Link>
            </Button>
          </div>
        }
      />
      <div className="@container/settings flex min-w-0 items-center gap-2 border-b">
        <nav className="flex h-11 min-w-0 flex-1 gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label={t('Settings sections', 'Einstellungsbereiche')}>
          {items.map(({ key, to, label }) => {
            const active = section === key;
            return (
              <Link
                key={key}
                ref={active ? activeItem : undefined}
                to={to}
                aria-current={active ? 'page' : undefined}
                className="relative inline-flex h-full shrink-0 items-center px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 aria-[current=page]:text-accent-foreground aria-[current=page]:font-semibold after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full aria-[current=page]:after:bg-primary"
              >
                {label}
              </Link>
            );
          })}
        </nav>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label={t('All settings sections', 'Alle Einstellungsbereiche')} className="shrink-0 @min-[49rem]/settings:hidden">
              <Menu />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            {items.map(({ key, to, label }) => (
              <DropdownMenuItem asChild key={key}>
                <Link to={to} aria-current={section === key ? 'page' : undefined}>
                  <WorkspaceIcon name={key} className="size-5" />{label}
                  {section === key && <Check className="ml-auto" />}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
