import { localize } from '../i18n';
import { archiveFolder, validateArchiveFiles } from './archive';
import { collectFolderAnalysisFiles, collectZipAnalysisFiles, isPrivateEnvironmentFile } from './project-analysis-input';

export type ProjectUpload = { label: string; size: number } & (
  | { kind: 'zip'; file: File }
  | { kind: 'files' | 'folder'; files: File[]; indexCandidate?: File }
);
export type UploadKind = ProjectUpload['kind'];

export function selectProjectUpload(kind: UploadKind, files: File[]): ProjectUpload {
  const first = files[0];
  if (!first) throw new Error(localize('No files selected.', 'Keine Dateien ausgewählt.'));
  const singleZip = files.length === 1 && /\.zip$/i.test(first.name);
  if (kind === 'zip' || (kind === 'files' && singleZip)) {
    if (!singleZip || !first.size) throw new Error(localize('Select one non-empty ZIP archive.', 'Wähle ein einzelnes, nicht leeres ZIP-Archiv aus.'));
    return { kind: 'zip', file: first, label: first.name, size: first.size };
  }

  const size = validateArchiveFiles(files, kind);
  if (kind === 'files' && files.some((file) => isPrivateEnvironmentFile(file.name))) {
    throw new Error(localize(
      'Remove private .env files from the selection. Add their values under Environment variables.',
      'Entferne private .env-Dateien aus der Auswahl. Trage ihre Werte unter Umgebungsvariablen ein.',
    ));
  }
  if (kind === 'folder') {
    const path = first.webkitRelativePath;
    return { kind, files, label: path.slice(0, path.indexOf('/')), size };
  }
  const pages = files.filter((file) => /\.html?$/i.test(file.name));
  const homepage = pages.find((file) => file.name === 'index.html');
  const indexCandidate = !homepage && pages.length === 1 ? pages[0] : undefined;
  return { kind, files, label: (homepage ?? indexCandidate ?? first).name, size, indexCandidate };
}

export function uploadRootError(upload: ProjectUpload | null, root = '') {
  if (upload?.kind !== 'files' || !root.trim().split('/').some((part) => part && part !== '.')) return undefined;
  return localize(
    'Individual files go in the project root. Clear the root directory or select a folder or ZIP containing “{root}”.',
    'Einzelne Dateien liegen im Hauptverzeichnis. Leere das Root-Verzeichnis oder wähle einen Ordner oder ein ZIP-Archiv mit „{root}“ aus.',
    { root: root.trim() },
  );
}

export function uploadNeedsHomepage(upload: ProjectUpload | null) {
  return upload?.kind === 'files' && upload.files.some((file) => /\.html?$/i.test(file.name))
    && !upload.files.some((file) => ['index.html', 'Dockerfile', 'package.json'].includes(file.name));
}

export function collectUploadAnalysisFiles(upload: ProjectUpload, signal: AbortSignal) {
  return upload.kind === 'zip'
    ? collectZipAnalysisFiles(upload.file, { signal })
    : collectFolderAnalysisFiles(upload.files, { signal });
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

export async function packProjectUpload(
  upload: ProjectUpload,
  onProgress: (progress: { percent: number; label: string; detail: string }) => void,
): Promise<File> {
  if (upload.kind === 'zip') return upload.file;
  return archiveFolder(upload.files, ({ current, total, processedBytes, totalBytes }) => {
    const ratio = totalBytes > 0 ? processedBytes / totalBytes : current / total;
    onProgress({
      percent: 2 + ratio * 16,
      label: localize('Packing files locally', 'Dateien werden lokal gepackt'),
      detail: localize(
        '{processed} / {totalBytes} · File {current} of {total}',
        '{processed} / {totalBytes} · Datei {current} von {total}',
        { processed: formatBytes(processedBytes), totalBytes: formatBytes(totalBytes), current, total },
      ),
    });
  });
}
