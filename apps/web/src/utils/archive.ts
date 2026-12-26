import { Zip, ZipDeflate } from 'fflate';
import { localize } from '../i18n';

export interface ArchiveProgress {
  phase: 'packing';
  current: number;
  total: number;
  processedBytes: number;
  totalBytes: number;
}

const EMPTY_CHUNK = new Uint8Array(0);
const YIELD_AFTER_BYTES = 2 * 1024 * 1024;

export function validateArchiveFiles(files: File[], kind: 'files' | 'folder'): number {
  if (!files.length) throw new Error(localize('No files selected.', 'Keine Dateien ausgewählt.'));
  // fflate creates ZIP32 archives. The worker also enforces a 2 GiB expanded limit.
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (files.length >= 65_535 || totalBytes > 2 * 1024 ** 3) {
    throw new Error(localize(
      'Select fewer than 65,535 files and at most 2 GB in total.',
      'Wähle weniger als 65.535 Dateien und insgesamt höchstens 2 GB aus.',
    ));
  }
  const paths = new Set<string>();
  const root = files[0]?.webkitRelativePath?.split('/')[0];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const segments = path.split('/');
    if (
      /[\\\u0000-\u001f\u007f]/.test(path) || /^[a-zA-Z]:/.test(path)
      || segments.some((segment) => !segment || segment === '.' || segment === '..')
      || segments.at(-1) !== file.name
      || (kind === 'files' && segments.length !== 1)
    ) {
      throw new Error(localize(
        'The file path “{path}” cannot be archived safely.',
        'Der Dateipfad „{path}“ kann nicht sicher gepackt werden.',
        { path },
      ));
    }
    if (kind === 'folder' && (segments.length < 2 || segments[0] !== root)) {
      throw new Error(localize(
        'The folder structure is missing or ambiguous. Select one folder or use a ZIP archive.',
        'Die Ordnerstruktur fehlt oder ist uneindeutig. Wähle einen einzelnen Ordner oder ein ZIP-Archiv aus.',
      ));
    }
    if (paths.has(path)) throw new Error(localize(
      'The file path “{path}” occurs more than once. Rename one of the files.',
      'Der Dateipfad „{path}“ kommt mehrfach vor. Benenne eine der Dateien um.',
      { path },
    ));
    paths.add(path);
  }
  return totalBytes;
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function archiveFolder(
  files: File[],
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<File> {
  const kind = files[0]?.webkitRelativePath ? 'folder' : 'files';
  const totalBytes = validateArchiveFiles(files, kind);
  let processedBytes = 0;
  let bytesSinceYield = 0;

  return new Promise((resolve, reject) => {
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    let settled = false;
    const archive = new Zip((error, data, final) => {
      if (settled) return;
      if (error) {
        settled = true;
        reject(error);
        return;
      }
      if (data.length > 0) chunks.push(data as Uint8Array<ArrayBuffer>);
      if (final) {
        settled = true;
        resolve(new File(chunks, kind === 'folder' ? 'project-folder.zip' : 'project-files.zip', { type: 'application/zip' }));
      }
    });

    void (async () => {
      try {
        for (let index = 0; index < files.length; index += 1) {
          if (settled) return;
          const file = files[index];
          if (!file) continue;
          const path = file.webkitRelativePath || file.name;
          const entry = new ZipDeflate(path, { level: 1 });
          archive.add(entry);
          onProgress?.({
            phase: 'packing',
            current: index + 1,
            total: files.length,
            processedBytes,
            totalBytes,
          });

          const reader = file.stream().getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              entry.push(value);
              processedBytes += value.byteLength;
              bytesSinceYield += value.byteLength;
              onProgress?.({
                phase: 'packing',
                current: index + 1,
                total: files.length,
                processedBytes,
                totalBytes,
              });
              if (bytesSinceYield >= YIELD_AFTER_BYTES) {
                bytesSinceYield = 0;
                await yieldToBrowser();
              }
            }
          } finally {
            reader.releaseLock();
          }
          entry.push(EMPTY_CHUNK, true);
        }
        archive.end();
      } catch (error) {
        if (settled) return;
        settled = true;
        archive.terminate();
        reject(error instanceof Error ? error : new Error(localize('The project files could not be archived.', 'Die Projektdateien konnten nicht gepackt werden.')));
      }
    })();
  });
}
