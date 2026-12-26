import { FileArchive, Files, FolderOpen, TriangleAlert, X } from 'lucide-react';
import { type ChangeEvent, type DragEvent, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { cn } from '../lib/utils';
import { formatBytes, selectProjectUpload, uploadNeedsHomepage, type ProjectUpload, type UploadKind } from '../utils/project-upload';
import { Button } from './ui';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Checkbox } from './ui/checkbox';
import { Label } from './ui/label';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';

const icons = { files: Files, folder: FolderOpen, zip: FileArchive };
const kinds = ['files', 'folder', 'zip'] as const;

export function ProjectUploadPicker({
  kind,
  selection,
  onChange,
  disabled,
  error,
}: {
  kind: UploadKind;
  selection: ProjectUpload | null;
  onChange: (kind: UploadKind, selection: ProjectUpload | null) => void;
  disabled: boolean;
  error?: string;
}) {
  const { t } = useI18n();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [selectionError, setSelectionError] = useState<string>();
  const Icon = icons[kind];
  const labels = {
    files: t('Files', 'Dateien'),
    folder: t('Folder', 'Ordner'),
    zip: 'ZIP',
  };
  const prompts = {
    files: t('Choose files', 'Dateien auswählen'),
    folder: t('Select project folder', 'Projektordner auswählen'),
    zip: t('Select ZIP archive', 'ZIP-Archiv auswählen'),
  };
  const descriptions = {
    files: t(
      'For websites, include index.html and its assets. Use Folder to keep subfolders.',
      'Für Websites wählst du index.html samt Dateien. Mit „Ordner“ bleiben Unterordner erhalten.',
    ),
    folder: t(
      'Keep the folder structure and all subfolders. Your browser packs the folder before upload.',
      'Die Ordnerstruktur mit allen Unterordnern bleibt erhalten. Dein Browser packt den Ordner vor dem Upload.',
    ),
    zip: t('Choose an archive containing your source code or build.', 'Wähle ein Archiv mit deinem Quellcode oder Build aus.'),
  };
  const message = selectionError ?? error;
  const indexCandidate = selection?.kind === 'files' ? selection.indexCandidate : undefined;

  function clear(nextKind: UploadKind) {
    setDragging(false);
    setSelectionError(undefined);
    onChange(nextKind, null);
  }

  function select(event: ChangeEvent<HTMLInputElement>) {
    acceptFiles(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = '';
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    if (kind === 'folder' || Array.from(event.dataTransfer.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      setSelectionError(t('Use the Folder picker to preserve the directory structure.', 'Wähle den Ordner über „Ordner“ aus, damit seine Struktur erhalten bleibt.'));
      return;
    }
    acceptFiles(Array.from(event.dataTransfer.files));
  }

  function acceptFiles(files: File[]) {
    if (!files.length || disabled) return;
    try {
      const upload = selectProjectUpload(kind, files);
      setSelectionError(undefined);
      onChange(upload.kind, upload);
    } catch (caught) {
      setSelectionError(caught instanceof Error ? caught.message : t('Check the selected files.', 'Prüfe die ausgewählten Dateien.'));
    }
  }

  return (
    <>
      <RadioGroup
        value={kind}
        onValueChange={(value) => clear(value as UploadKind)}
        disabled={disabled}
        aria-label={t('Upload type', 'Upload-Typ')}
        className="grid-cols-3 gap-1.5 sm:gap-2"
      >
        {kinds.map((option) => {
          const OptionIcon = icons[option];
          return (
            <Label
              key={option}
              htmlFor={`${id}-${option}`}
              className={cn(
                'min-h-10 cursor-pointer justify-center gap-1.5 rounded-lg border px-1 text-xs transition-colors sm:justify-start sm:gap-2 sm:px-3 sm:text-sm',
                'has-[button:focus-visible]:border-ring has-[button:focus-visible]:ring-3 has-[button:focus-visible]:ring-ring/25',
                'has-[button:disabled]:cursor-not-allowed has-[button:disabled]:opacity-60',
                option === kind
                  ? 'border-ring/50 bg-accent text-accent-foreground ring-1 ring-ring/20'
                  : 'border-border bg-background/50 hover:bg-accent/50 hover:text-accent-foreground',
              )}
            >
              <RadioGroupItem id={`${id}-${option}`} value={option} className="focus-visible:ring-0" />
              <OptionIcon className="hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
              {labels[option]}
            </Label>
          );
        })}
      </RadioGroup>

      {selection ? (
        <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/20 p-3.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground">
            <Icon className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1" role="status">
            <strong className="block truncate text-sm" title={selection.label}>
              {selection.kind === 'files' && selection.files.length > 1
                ? t('{count} files', '{count} Dateien', { count: selection.files.length })
                : selection.label}
            </strong>
            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
              {selection.kind === 'folder' && t('{count} files · ', '{count} Dateien · ', { count: selection.files.length })}
              {formatBytes(selection.size)} · {selection.kind === 'zip'
                ? t('ZIP contents as project source', 'ZIP-Inhalt als Projektquelle')
                : t('Packed in your browser', 'Wird im Browser gepackt')}
            </span>
            {selection.kind === 'files' && selection.files.length > 1 && (
              <span className="mt-1 block truncate text-xs text-muted-foreground">
                {selection.files.slice(0, 4).map((file) => file.name).join(', ')}{selection.files.length > 4 ? ' …' : ''}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => clear(kind)}
            disabled={disabled}
            aria-label={t('Remove selection', 'Auswahl entfernen')}
            className="shrink-0 text-muted-foreground hover:text-destructive"
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <div
          role="group"
          aria-label={t('Upload area', 'Upload-Bereich')}
          onDrop={drop}
          onDragOver={event => {
            event.preventDefault();
            const allowed = !disabled && kind !== 'folder' && event.dataTransfer.types.includes('Files');
            event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
            setDragging(allowed);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
          }}
          className={cn(
            'group flex flex-col items-center rounded-xl border border-dashed px-4 py-5 text-center transition-colors sm:px-8 sm:py-7',
            dragging ? 'border-primary bg-accent' : 'border-input bg-muted/25',
          )}
        >
          <span className={cn('mb-3 grid size-10 place-items-center rounded-xl border bg-card text-foreground shadow-panel transition-transform', dragging && 'motion-safe:-translate-y-1')}>
            <Icon className="size-5" aria-hidden="true" />
          </span>
          {kind !== 'folder' && <strong className="mb-1 hidden font-medium [@media(pointer:fine)]:block">
            {kind === 'zip' ? t('Drop a ZIP archive here', 'ZIP-Archiv hier ablegen') : t('Drop files here', 'Dateien hier ablegen')}
          </strong>}
          <p id={`${id}-hint`} className="max-w-md text-[13px] leading-relaxed text-muted-foreground">{descriptions[kind]}</p>
          <input
            key={kind}
            ref={inputRef}
            hidden
            id={id}
            type="file"
            accept={kind === 'zip' ? '.zip,application/zip' : undefined}
            multiple={kind !== 'zip'}
            webkitdirectory={kind === 'folder' ? '' : undefined}
            directory={kind === 'folder' ? '' : undefined}
            onChange={select}
            disabled={disabled}
            tabIndex={-1}
            aria-label={prompts[kind]}
          />
          <Button
            id={`${kind}-upload-trigger`}
            type="button"
            variant="outline"
            size="lg"
            className="mt-4 max-w-full"
            onClick={() => inputRef.current?.click()}
            aria-controls={id}
            aria-describedby={`${id}-hint`}
            disabled={disabled}
          >
            <Icon data-icon="inline-start" aria-hidden="true" />
            <span className="truncate">{prompts[kind]}</span>
          </Button>
          <span className="mt-3 text-xs text-muted-foreground">
            {t('Large files are transferred in 10 MB chunks.', 'Große Dateien werden in 10-MB-Blöcken übertragen.')}
          </span>
        </div>
      )}

      {indexCandidate && selection?.kind === 'files' ? (
        <div className="flex items-start gap-3">
          <Checkbox
            id={id + '-index'}
            disabled={disabled}
            checked={!selection.files.includes(indexCandidate)}
            onCheckedChange={(checked) => {
              const files = selection.files.map((file) => {
                if (file !== indexCandidate && file.name !== 'index.html') return file;
                return checked === true ? new File([indexCandidate], 'index.html', { type: indexCandidate.type }) : indexCandidate;
              });
              onChange(kind, { ...selection, files });
            }}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={id + '-index'} className="wrap-anywhere">{t('Use as index.html', 'Als index.html verwenden')}</Label>
            <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
              {t(
                'A static website needs index.html. Only the uploaded copy of “{file}” gets this name.',
                'Eine statische Website braucht eine index.html. Nur die hochgeladene Kopie von „{file}“ erhält diesen Namen.',
                { file: indexCandidate.name },
              )}
            </p>
          </div>
        </div>
      ) : uploadNeedsHomepage(selection) && (
        <Alert>
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('Missing index.html', 'index.html fehlt')}</AlertTitle>
          <AlertDescription>{t('Name your homepage index.html and select the files again.', 'Benenne die Startseite in index.html um und wähle die Dateien erneut aus.')}</AlertDescription>
        </Alert>
      )}

      {message && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('Check your selection', 'Auswahl prüfen')}</AlertTitle>
          <AlertDescription className="wrap-anywhere">{message}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
