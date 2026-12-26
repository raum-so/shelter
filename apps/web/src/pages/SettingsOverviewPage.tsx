import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useExpertMode } from '@/components/ExpertMode';
import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { sectionGuides, sectionLabels, type SettingsSection } from '@/components/settings/sections';
import { PageIntro } from '@/components/ui';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';

export function SettingsOverviewPage() {
  const { t } = useI18n();
  const { expert, temporary, setExpert } = useExpertMode();
  const labels = sectionLabels(t);
  const guides = sectionGuides(t);
  const groups: { title: string; sections: SettingsSection[] }[] = [
    { title: t('Your workspace', 'Dein Arbeitsbereich'), sections: ['security', 'branding', 'api', 'updates'] },
    { title: t('Publishing', 'Veröffentlichen'), sections: ['cloudflare', 'github', 'smtp', 'builds'] },
  ];
  return (
    <div className="grid min-w-0 gap-7">
      <PageIntro mark={<WorkspaceIcon name="settings" className="size-11 sm:size-13" />}
        title={t('Settings', 'Einstellungen')}
        description={t('Choose how much detail you see, then open the area you want to change.', 'Wähle, wie viele Details du sehen möchtest. Darunter findest du alle Einstellungen.')} />
      <Card>
        <CardContent className="flex items-start justify-between gap-5">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="expert-mode" className="w-fit cursor-pointer font-semibold">{t('Expert mode', 'Expertenmodus')}</label>
            <p id="expert-description" className="max-w-prose text-sm leading-relaxed text-muted-foreground">
              {t('Show technical details like build options, server measurements and version IDs right away. You can also open them individually.', 'Zeigt technische Details wie Build-Optionen, Serverwerte und Versionsnummern direkt an. Du kannst sie auch einzeln aufklappen.')}
            </p>
            <p id="expert-scope" role="status" className="mt-1 text-xs text-muted-foreground">
              {temporary
                ? t('This choice lasts until you reload or sign out.', 'Diese Auswahl gilt bis zum Neuladen oder Abmelden.')
                : t('Only for your account in this browser. Your sites stay unchanged.', 'Gilt nur für dein Konto in diesem Browser. Deine Websites bleiben unverändert.')}
            </p>
          </div>
          <Switch id="expert-mode" aria-describedby="expert-description expert-scope" checked={expert} onCheckedChange={setExpert} className="mt-1 mr-1" />
        </CardContent>
      </Card>
      <div className="grid min-w-0 items-start gap-7 xl:grid-cols-2">
        {groups.map(({ title, sections }) => (
          <section key={title} className="grid min-w-0 gap-3">
            <h2 className="section-name">{title}</h2>
            <Card className="gap-0 divide-y py-0">
              {sections.map(key => (
                <Link key={key} to={`/settings/${key}`} className="flex min-w-0 items-center gap-3 px-4 py-4 outline-offset-2 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring sm:gap-4 sm:px-6">
                  <WorkspaceIcon name={key} className="size-8" />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="text-sm font-semibold">{labels[key]}</span>
                    <span className="text-sm leading-snug text-muted-foreground">{guides[key]}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              ))}
            </Card>
          </section>
        ))}
      </div>
    </div>
  );
}
