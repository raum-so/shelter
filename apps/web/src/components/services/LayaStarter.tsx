import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Copy, Tags } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { Button, Field } from '@/components/ui';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useI18n } from '@/i18n';

export function LayaStarter() {
  const { t } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('Laya');
  const copyRevision = useRef(0);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'error'>('idle');
  const [token, setToken] = useState('');
  const create = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async () => {
      const { layaArchive } = await import('@/templates/laya/archive');
      return api.createUploadProject({
        name: name.trim(), runtimeProfile: 'inference-cpu', buildType: 'dockerfile',
        port: 8000, healthcheckPath: '/health', staticBasePath: null,
        environment: [{ key: 'LAYA_TOKEN', value: token }],
      }, layaArchive());
    },
    onSuccess: project => {
      setToken('');
      setOpen(false);
      void client.invalidateQueries({ queryKey: ['overview'] });
      void client.invalidateQueries({ queryKey: ['projects'] });
      navigate('/projects/' + encodeURIComponent(project.id));
    },
  });
  const details = create.error instanceof ApiError ? create.error.details : null;
  const code = details && typeof details === 'object' && 'code' in details ? details.code : null;
  const valid = name.trim().length >= 2 && /^[A-Za-z0-9]{32,128}$/.test(token);
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/40">
            <Tags className="size-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <div className="grid gap-1">
            <h2 className="font-semibold">{t('Classify text with Laya', 'Texte mit Laya sortieren')}</h2>
            <p className="text-sm text-muted-foreground">{t('Sort messages into categories on your server.', 'Ordne Nachrichten auf deinem Server passenden Kategorien zu.')}</p>
          </div>
        </div>
        <Dialog open={open} onOpenChange={next => {
          if (create.isPending) return;
          setOpen(next);
          if (!next) { copyRevision.current++; setToken(''); setCopy('idle'); create.reset(); }
        }}>
          <DialogTrigger asChild>
            <Button variant="outline" className="w-full sm:w-auto">{t('Set up Laya', 'Laya einrichten')}</Button>
          </DialogTrigger>
          <DialogContent showCloseButton={!create.isPending}>
            <DialogHeader>
              <DialogTitle>{t('Set up Laya', 'Laya einrichten')}</DialogTitle>
              <DialogDescription>{t('Shelter downloads the multilingual model and starts it as a separate project. You can connect a domain later.', 'Shelter lädt das mehrsprachige Modell und startet es als eigenes Projekt. Eine Domain kannst du später verbinden.')}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-5" onSubmit={event => {
              event.preventDefault();
              if (valid && !create.isPending) create.mutate();
            }}>
              <Field label={t('Project name', 'Projektname')} name="modelName" value={name} maxLength={80}
                onChange={event => setName(event.target.value)} disabled={create.isPending} />
              <Field label={t('Access key', 'Zugriffsschlüssel')} name="modelAccess" type="password" autoComplete="new-password"
                hint={t('Save the key in your password manager. Your app needs it to use Laya.', 'Speichere den Schlüssel im Passwortmanager. Deine App braucht ihn für den Zugriff auf Laya.')}
                value={token} maxLength={128} onChange={event => { copyRevision.current++; setCopy('idle'); setToken(event.target.value); }} disabled={create.isPending} />
              <div className="grid justify-items-start gap-2">
                <Button type="button" variant="outline" size="sm" disabled={create.isPending} onClick={async () => {
                  const revision = ++copyRevision.current;
                  const value = token || Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
                  try {
                    await navigator.clipboard.writeText(value);
                    if (revision !== copyRevision.current) return;
                    if (!token) setToken(value);
                    setCopy('copied');
                  } catch { if (revision === copyRevision.current) setCopy('error'); }
                }}>
                  <Copy aria-hidden="true" />
                  {token ? t('Copy key', 'Schlüssel kopieren') : t('Generate and copy key', 'Schlüssel erstellen und kopieren')}
                </Button>
                {copy === 'copied' && <p role="status">{t('Key copied', 'Schlüssel kopiert')}</p>}
                {(copy === 'error' || (token && !/^[A-Za-z0-9]{32,128}$/.test(token))) &&
                  <p role="alert">{t('Enter a random key of 32–128 letters and digits from your password manager.', 'Gib einen Zufallsschlüssel mit 32–128 Buchstaben und Ziffern aus deinem Passwortmanager ein.')}</p>}
              </div>
              <details className="text-sm text-muted-foreground">
                <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">{t('Server requirements', 'Serveranforderungen')}</summary>
                <p className="mt-2">{t('Requires 2 CPU cores, 5 GB of available memory and at least 10 GB of free storage. The app can use up to 4 GB of memory.', 'Benötigt 2 CPU-Kerne, 5 GB verfügbaren Arbeitsspeicher und mindestens 10 GB freien Speicherplatz. Die App nutzt bis zu 4 GB Arbeitsspeicher.')}</p>
              </details>
              {create.isError && <p role="alert" className="text-sm text-destructive">
                {code === 'INFERENCE_CAPACITY_LOW'
                  ? t('There is too little capacity. Check the server before trying again.', 'Die Kapazität reicht nicht aus. Prüfe den Server vor einem neuen Versuch.')
                  : code === 'INFERENCE_METRICS_UNAVAILABLE'
                    ? t('Check the build service and wait for current measurements.', 'Prüfe den Build-Dienst und warte auf aktuelle Messwerte.')
                    : t('Could not confirm creation. Check Projects before trying again.', 'Erstellung nicht bestätigt. Prüfe vor einem neuen Versuch die Projektliste.')}
              </p>}
              <DialogFooter>
                <Button type="submit" disabled={!valid || create.isPending} loading={create.isPending}>
                  {t('Create project', 'Projekt erstellen')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
