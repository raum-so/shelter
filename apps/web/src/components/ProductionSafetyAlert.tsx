import { ArrowRight, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { CloudflareAccessProtection } from '../types';
import { useI18n } from '@/i18n';
import { Button } from './ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function ProductionSafetyAlert({ accessProtection }: { accessProtection?: CloudflareAccessProtection }) {
  const { t } = useI18n();
  if (accessProtection?.status !== 'action_required' || !accessProtection.panelDomain) return null;

  return (
    <Alert variant="destructive" className="items-start border-destructive/50 bg-destructive/[0.045] p-4">
      <ShieldAlert aria-hidden="true" />
      <AlertTitle>{t('Check who can reach your panel', 'Prüfe den Zugang zu deinem Panel')}</AlertTitle>
      <AlertDescription className="[overflow-wrap:anywhere]">
        {t(
          'Your panel is online at {hostname}. An administrator still needs to confirm Cloudflare Access. Shelter cannot check these rules automatically. You can still publish your sites.',
          'Dein Panel ist unter {hostname} online. Die Bestätigung für Cloudflare Access durch einen Administrator fehlt. Shelter prüft die Regeln nicht automatisch. Du kannst weiterhin Websites veröffentlichen.',
          { hostname: accessProtection.panelDomain },
        )}
      </AlertDescription>
      <div className="col-span-full mt-2 sm:col-start-2">
        <Button variant="outline" size="sm" asChild>
          <Link to="/settings/cloudflare">{t('Review panel protection', 'Panel-Schutz prüfen')} <ArrowRight aria-hidden="true" /></Link>
        </Button>
      </div>
    </Alert>
  );
}
