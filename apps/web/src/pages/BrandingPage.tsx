import { Help } from '@/components/Help';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, ImagePlus, Moon, RotateCcw, Save, Sun, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { setBranding, type BrandPalette, type Branding, type BrandingState } from '@/lib/brand';
import { useI18n } from '@/i18n';
import { SettingsHeader } from '@/components/settings/SettingsHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { NavigationGuard } from '@/components/NavigationGuard';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

async function readLogo(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) throw new Error('IMAGE_INVALID');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('IMAGE_INVALID');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL('image/png');
    if (result.length > 699_050) throw new Error('IMAGE_INVALID');
    return result;
  } finally { bitmap.close(); }
}

function LogoField({ label, value, onChange }: {
  label: string;
  value: string | null;
  onChange: (file: File | null) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-36 flex-1 items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted/25">
          {value
            ? <img src={value} alt="" className="size-8 object-contain" />
            : <ImagePlus className="size-4 text-muted-foreground" aria-hidden="true" />}
        </span>
        <span className="text-sm font-medium">{label}</span>
      </div>
      <input
        ref={input}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onChange(file);
        }}
      />
      <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()}>
        {value ? t('Replace', 'Ersetzen') : t('Choose', 'Auswählen')}{' '}
        <span className="sr-only">{label}</span>
      </Button>
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={t('Remove {label}', '{label} entfernen', { label })}
          onClick={() => onChange(null)}
        >
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

export function BrandingPage() {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['branding-settings'], queryFn: api.branding });
  const [saved, setSaved] = useState<BrandingState | null>(null);
  const [draft, setDraft] = useState<Branding | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<'light' | 'dark'>(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light');
  const importInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (query.data && !saved) { setSaved(query.data); setDraft(query.data.profile); setBranding(query.data); }
  }, [query.data, saved]);
  const dirty = Boolean(saved && draft && JSON.stringify(saved.profile) !== JSON.stringify(draft));
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty]);
  const commit = (state: BrandingState) => {
    queryClient.setQueryData(['branding-settings'], state);
    setSaved(state); setDraft(state.profile); setBranding(state); setError('');
    setNotice(t('Branding is active across the platform.', 'Das Branding ist auf der gesamten Plattform aktiv.'));
  };
  const message = (cause: unknown) => {
    if (cause instanceof ApiError && cause.details && typeof cause.details === 'object' && 'details' in cause.details) {
      const details = cause.details.details;
      if (Array.isArray(details)) return details.map((detail: { path?: string; message?: string }) => `${detail.path ?? ''}: ${detail.message ?? ''}`).join(' · ');
    }
    return cause instanceof Error ? cause.message : t('The operation failed. Please try again.', 'Die Aktion ist fehlgeschlagen. Bitte versuche es erneut.');
  };
  const save = useMutation({ mutationFn: () => api.saveBranding(draft!, saved!.revision), onSuccess: commit, onError: (cause) => setError(message(cause)) });
  const reset = useMutation({ mutationFn: () => api.resetBranding(saved!.revision), onSuccess: (state) => { commit(state); setResetOpen(false); }, onError: (cause) => { setResetOpen(false); setError(message(cause)); } });
  const locked = busy || save.isPending || reset.isPending;
  function update<K extends keyof Branding>(key: K, value: Branding[K]) {
    setDraft((current) => current && ({ ...current, [key]: value })); setError(''); setNotice('');
  }
  async function importProfile(file: File) {
    setBusy(true); setError(''); setNotice('');
    try {
      if (file.size > 2_200_000) throw new Error(t('The branding file must be smaller than 2.2 MB.', 'Die Branding-Datei muss kleiner als 2,2 MB sein.'));
      let parsed: unknown;
      try { parsed = JSON.parse(await file.text()); } catch { throw new Error(t('Select a valid branding JSON export.', 'Wähle einen gültigen Branding-JSON-Export.')); }
      const result = await api.validateBranding(parsed);
      setDraft(result.profile);
      setNotice(t('Import loaded into the preview. Save to apply it.', 'Import in die Vorschau geladen. Zum Übernehmen speichern.'));
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function exportProfile() {
    setBusy(true); setError('');
    try {
      const profile = await api.exportBranding();
      const url = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'branding.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  if (query.isError && !saved) return <div className="grid gap-5"><SettingsHeader section="branding" /><Alert variant="destructive"><AlertDescription>{message(query.error)}</AlertDescription></Alert><Button onClick={() => query.refetch()}>{t('Try again', 'Erneut versuchen')}</Button></div>;
  if (!draft || !saved) return <div className="grid gap-5"><SettingsHeader section="branding" /><Skeleton className="h-64 w-full" /></div>;
  const textFields: Array<[keyof Pick<Branding, 'name' | 'claim' | 'description' | 'loginMessage' | 'footer'>, string, number]> = [
    ['name', t('Platform name', 'Plattformname'), 60], ['claim', t('Tagline', 'Slogan'), 120],
    ['description', t('Description for browsers and search', 'Beschreibung für Browser und Suche'), 300],
    ['loginMessage', t('Sign-in message', 'Hinweis auf der Anmeldeseite'), 300], ['footer', t('Footer text', 'Fußzeilentext'), 200],
  ];
  const linkFields: Array<[keyof Pick<Branding, 'supportUrl' | 'documentationUrl' | 'privacyUrl' | 'legalUrl'>, string]> = [
    ['supportUrl', t('Support URL', 'Hilfe-URL')], ['documentationUrl', t('Documentation URL', 'Dokumentations-URL')],
    ['privacyUrl', t('Privacy URL', 'Datenschutz-URL')], ['legalUrl', t('Legal URL', 'Impressum-URL')],
  ];
  const contrast = { light: paletteContrast(draft.light), dark: paletteContrast(draft.dark) };
  const legible = contrast.light >= 4.5 && contrast.dark >= 4.5;
  const canSave = dirty && !locked && legible && Boolean(draft.name.trim());
  const lightLogo = draft.logoLight ?? draft.icon ?? draft.logoDark;
  const previewLinks = linkFields.filter(([key]) => draft[key]).map(([, label]) => label.replace(/ URL|-URL/g, '')).join(' · ');
  return <div className="@container/brand flex min-w-0 max-w-6xl flex-col gap-6">
    <SettingsHeader section="branding" />
    <NavigationGuard when={dirty || locked} locked={locked} title={t('Discard branding changes?', 'Branding-Änderungen verwerfen?')} description={t('Your unsaved preview will be lost.', 'Deine ungespeicherte Vorschau geht verloren.')} />
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Badge variant={dirty ? 'secondary' : 'outline'} role="status">
        {!dirty && <CheckCircle2 data-icon="inline-start" />}
        {dirty ? t('Unsaved changes', 'Ungespeicherte Änderungen') : t('Saved profile', 'Gespeichertes Profil')}
      </Badge>
      <div className="flex flex-wrap gap-2">
        <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importProfile(file); }} />
        <Button variant="outline" size="sm" disabled={locked} onClick={() => importInput.current?.click()}><Upload data-icon="inline-start" />{t('Import', 'Importieren')}</Button>
        <Button variant="outline" size="sm" disabled={locked} onClick={exportProfile} aria-label={t('Export saved profile', 'Gespeichertes Profil exportieren')}><Download data-icon="inline-start" />{t('Export', 'Exportieren')}</Button>
      </div>
    </div>
    {error && <Alert variant="destructive"><AlertDescription>{error}<Button variant="link" className="h-auto max-w-full whitespace-normal px-0 text-left" disabled={locked || query.isFetching} onClick={async () => {
      const result = await query.refetch();
      if (result.isSuccess) {
        setSaved(result.data);
        setDraft(result.data.profile);
        setBranding(result.data);
        setError('');
      } else setError(message(result.error));
    }}>{t('Discard draft and reload', 'Entwurf verwerfen und neu laden')}</Button></AlertDescription></Alert>}
    {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
    <div className="grid min-w-0 grid-cols-1 items-start gap-6 @min-[52rem]/brand:grid-cols-[minmax(0,1fr)_20rem] @min-[65rem]/brand:grid-cols-[minmax(0,1fr)_22rem]">
    <form className="@container/editor grid min-w-0 grid-cols-1 gap-6" onSubmit={(event) => {
      event.preventDefault();
      if (!canSave) return;
      setError('');
      setNotice('');
      save.mutate();
    }}>
      <fieldset disabled={locked} className="grid min-w-0 gap-6">
        <Card><CardHeader><CardTitle>{t('Identity', 'Name und Kurzbeschreibung')}</CardTitle><CardDescription>{t('Used throughout navigation, page titles, sign-in and public access pages.', 'Gilt für Navigation, Seitentitel, Anmeldung und öffentliche Zugriffsseiten.')}</CardDescription></CardHeader><CardContent><FieldGroup className="grid gap-4 sm:grid-cols-2">
          {textFields.map(([key, label, maxLength]) => (
            <Field key={key} className={key !== 'name' && key !== 'claim' ? 'sm:col-span-2' : undefined}>
              <FieldLabel htmlFor={`brand-${key}`}>{label}</FieldLabel>
              {key === 'description' || key === 'loginMessage'
                ? <Textarea id={`brand-${key}`} value={draft[key]} rows={2} maxLength={maxLength}
                    onChange={event => update(key, event.target.value.replace(/[\r\n]+/g, ' '))} />
                : <Input id={`brand-${key}`} value={draft[key]} required={key === 'name'} maxLength={maxLength}
                    onChange={event => update(key, event.target.value)} />}
            </Field>
          ))}
        </FieldGroup></CardContent></Card>
        <Card><CardHeader><div className="flex items-center gap-1"><CardTitle>{t('Logos and app icon', 'Logos und App-Symbol')}</CardTitle>
          <Help topic={t('App icon', 'App-Symbol')} text={t('A square image without fine text works well at small sizes. Shelter stores each image as a PNG up to 1024 pixels and 512 KiB.', 'Ein quadratisches Bild ohne kleine Schrift ist auch im Browser-Tab gut erkennbar. Shelter speichert jedes Bild als PNG mit bis zu 1024 Pixeln und 512 KiB.')} /></div><CardDescription>{t('Choose images for light and dark mode. Use PNG, JPEG or WebP up to 2 MB. The icon appears in browser tabs and on the home screen.', 'Lade je ein Bild für den hellen und dunklen Modus hoch. PNG, JPEG oder WebP bis 2 MB. Das Symbol erscheint im Browser-Tab und auf dem Startbildschirm.')}</CardDescription></CardHeader><CardContent><FieldGroup>
          <Field><FieldLabel htmlFor="logo-layout">{t('Logo layout', 'Logo-Darstellung')}</FieldLabel><NativeSelect id="logo-layout" value={draft.logoLayout} onChange={(event) => update('logoLayout', event.target.value as Branding['logoLayout'])}><NativeSelectOption value="symbol">{t('Symbol beside the platform name', 'Symbol neben dem Plattformnamen')}</NativeSelectOption><NativeSelectOption value="wordmark">{t('Wide logo replaces the name', 'Breites Logo ersetzt den Namen')}</NativeSelectOption></NativeSelect></Field>
          {(['logoLight', 'logoDark', 'icon'] as const).map((key) => (
            <LogoField
              key={key}
              value={draft[key]}
              label={key === 'logoLight' ? t('Light logo', 'Logo für Hellmodus') : key === 'logoDark' ? t('Dark logo', 'Logo für Dunkelmodus') : t('App icon / favicon', 'App-Symbol / Favicon')}
              onChange={async (file) => {
                if (!file) return update(key, null);
                setBusy(true);
                setNotice('');
                try {
                  update(key, await readLogo(file));
                } catch {
                  setError(t('This image could not be used. Choose a smaller PNG, JPEG or WebP image.', 'Dieses Bild konnte nicht verwendet werden. Wähle ein kleineres PNG-, JPEG- oder WebP-Bild.'));
                } finally {
                  setBusy(false);
                }
              }}
            />
          ))}
        </FieldGroup></CardContent></Card>
        <div className="grid gap-6 @min-[40rem]/editor:grid-cols-2">
          {(['light', 'dark'] as const).map((mode) => (
            <Card key={mode} className="gap-4">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  {mode === 'light' ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
                  {mode === 'light' ? t('Light colors', 'Helle Farben') : t('Dark colors', 'Dunkle Farben')}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <FieldGroup className="gap-3">
                  {(['primary', 'background', 'foreground', 'surface'] as const).map((key) => (
                    <Field key={key} orientation="horizontal" className="grid grid-cols-[minmax(0,1fr)_2.25rem_4rem] items-center">
                      <FieldLabel htmlFor={`brand-${mode}-${key}`} className="leading-snug">
                        {({ primary: t('Accent', 'Akzent'), background: t('Background', 'Hintergrund'), foreground: t('Text', 'Text'), surface: t('Cards and navigation', 'Karten und Navigation') })[key]}
                      </FieldLabel>
                      <Input
                        className="size-9 cursor-pointer p-1"
                        id={`brand-${mode}-${key}`}
                        type="color"
                        value={draft[mode][key]}
                        onChange={(event) => {
                          setPreviewMode(mode);
                          update(mode, { ...draft[mode], [key]: event.target.value });
                        }}
                      />
                      <span className="font-mono text-xs">{draft[mode][key]}</span>
                    </Field>
                  ))}
                </FieldGroup>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs" role="status">
                  {contrast[mode] >= 4.5 ? (
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                      {t('Text contrast', 'Textkontrast')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-destructive">
                      <TriangleAlert className="size-3.5" aria-hidden="true" />
                      {t('Increase text contrast to 4.5:1', 'Erhöhe den Textkontrast auf 4,5:1')}
                    </span>
                  )}
                  <span className="font-mono tabular-nums">{(Math.floor(contrast[mode] * 100) / 100).toLocaleString(locale)}:1</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
        <Card><CardHeader><CardTitle>{t('Support and legal links', 'Hilfe und rechtliche Hinweise')}</CardTitle><CardDescription>{t('Optional HTTPS links shown in the panel, sign-in and public access pages. Leave blank to hide.', 'Optionale HTTPS-Links für Panel, Anmeldung und öffentliche Zugriffsseiten. Leer lassen zum Ausblenden.')}</CardDescription></CardHeader><CardContent><FieldGroup className="grid gap-4 sm:grid-cols-2">{linkFields.map(([key, label]) => <Field key={key}><FieldLabel htmlFor={`brand-${key}`}>{label}</FieldLabel><Input id={`brand-${key}`} type="url" value={draft[key]} maxLength={2048} placeholder="https://" onChange={(event) => update(key, event.target.value)} /></Field>)}</FieldGroup></CardContent></Card>
      </fieldset>
      <p className="text-xs text-muted-foreground">{t('Text must remain readable on backgrounds and cards (minimum contrast 4.5:1). Button text adjusts automatically.', 'Text muss auf Hintergründen und Karten lesbar bleiben (Mindestkontrast 4,5:1). Buttontext passt sich automatisch an.')}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="outline" disabled={locked} onClick={() => setResetOpen(true)}><RotateCcw data-icon="inline-start" />{t('Restore defaults', 'Standard wiederherstellen')}</Button>
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!dirty || locked} onClick={() => { setDraft(saved.profile); setError(''); setNotice(''); }}>{t('Discard', 'Verwerfen')}</Button><Button type="submit" disabled={!canSave}>{save.isPending ? <Spinner /> : <Save data-icon="inline-start" />}{t('Save branding', 'Branding speichern')}</Button></div>
      </div>
    </form>
    <aside className="order-first min-w-0 @min-[52rem]/brand:sticky @min-[52rem]/brand:top-6 @min-[52rem]/brand:order-last">
      <Card className="gap-3">
        <CardHeader>
          <CardTitle>{t('Live preview', 'Live-Vorschau')}</CardTitle>
        </CardHeader>
        <CardContent>
          <Tabs value={previewMode} onValueChange={value => setPreviewMode(value as 'light' | 'dark')} className="gap-4">
            <TabsList className="w-full" aria-label={t('Preview appearance', 'Vorschau-Erscheinungsbild')}>
              <TabsTrigger value="light"><Sun />{t('Light', 'Hell')}</TabsTrigger>
              <TabsTrigger value="dark"><Moon />{t('Dark', 'Dunkel')}</TabsTrigger>
            </TabsList>
            {(['light', 'dark'] as const).map((mode) => {
              const palette = draft[mode];
              const logo = mode === 'dark' ? draft.logoDark ?? lightLogo : lightLogo;
              const wordmark = draft.logoLayout === 'wordmark' && Boolean(logo);
              return (
                <TabsContent key={mode} value={mode}>
                  <section
                    aria-label={t('Branding preview', 'Branding-Vorschau')}
                    className="branding-preview flex min-w-0 flex-col gap-4 rounded-lg border p-4 wrap-anywhere"
                    style={{ backgroundColor: palette.background, color: palette.foreground }}
                  >
                    <div className="flex min-w-0 items-center justify-center gap-3">
                      {logo
                        ? <img src={logo} alt="" className={wordmark ? 'h-10 w-32 object-contain' : 'size-9 shrink-0 object-contain'} />
                        : draft.name === 'Shelter'
                          ? <img src="/brand/shelter-icon-64.png" alt="" className="size-8 shrink-0 rounded-[23%]" />
                          : <span className="grid size-8 shrink-0 place-items-center rounded-md text-xl font-semibold" style={{ backgroundColor: draft.light.primary, color: contrastText(draft.light.primary) }}>
                              {Array.from(draft.name)[0]?.toUpperCase()}
                            </span>}
                      {!wordmark && (
                        <div className="min-w-0">
                          <strong className="block text-lg tracking-tight">{draft.name}</strong>
                          <span className="text-xs">{draft.claim}</span>
                        </div>
                      )}
                    </div>
                    <div className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border p-4" style={{ backgroundColor: palette.surface }}>
                      <strong className="font-display text-2xl font-medium tracking-tight">{t('Sign in', 'Anmelden')}</strong>
                      <p className="text-sm leading-relaxed">{draft.loginMessage || t('Sign in with your {name} administrator account to manage your websites.', 'Melde dich mit deinem Admin-Konto bei {name} an, um deine Websites zu verwalten.', { name: draft.name })}</p>
                      <span className="action-primary mt-2 rounded-lg p-2 text-center text-sm font-medium" style={{ backgroundColor: palette.primary, color: contrastText(palette.primary) }}>
                        {t('Sign in', 'Anmelden')}
                      </span>
                    </div>
                    {draft.footer && <p className="text-xs">{draft.footer}</p>}
                    {previewLinks && <p className="text-xs">{previewLinks}</p>}
                  </section>
                </TabsContent>
              );
            })}
          </Tabs>
        </CardContent>
      </Card>
    </aside>
    </div>
    <AlertDialog open={resetOpen} onOpenChange={(value) => { if (!locked) setResetOpen(value); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('Restore the original branding?', 'Ursprüngliches Branding wiederherstellen?')}</AlertDialogTitle><AlertDialogDescription>{t('The platform will use the default name, images and colors. Export your saved profile first if you want to keep it.', 'Die Plattform verwendet wieder Standardnamen, -bilder und -farben. Exportiere zuerst dein gespeichertes Profil, wenn du es behalten möchtest.')}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={locked}>{t('Cancel', 'Abbrechen')}</AlertDialogCancel><AlertDialogAction disabled={locked} onClick={(event) => { event.preventDefault(); reset.mutate(); }}>{reset.isPending && <Spinner />}{t('Restore defaults', 'Standard wiederherstellen')}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return rgb[0]! * .2126 + rgb[1]! * .7152 + rgb[2]! * .0722;
}

function contrastText(primary: string) {
  return luminance(primary) > .179 ? '#000000' : '#ffffff';
}

function paletteContrast(palette: BrandPalette): number {
  const text = luminance(palette.foreground);
  return Math.min(...[palette.background, palette.surface].map((hex) => {
    const background = luminance(hex);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  }));
}
