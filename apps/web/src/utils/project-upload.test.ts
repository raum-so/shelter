import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { isLikelyFileStorageFolder } from './file-storage';
import { collectUploadAnalysisFiles, packProjectUpload, selectProjectUpload, uploadRootError } from './project-upload';

function folderFile(path: string) {
  const file = new File(['site'], path.split('/').at(-1) ?? 'file');
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

it('packages every loose file at the project root and analyzes only allowed content', async () => {
  const files = [
    new File(['body {}'], 'Site version 2.css'),
    new File(['<html>'], 'index.html'),
    new File([new Uint8Array([0, 7, 255])], 'Grüße 2026.pdf'),
    new File(['{}'], 'package.json'),
  ];
  const selection = selectProjectUpload('files', files);
  expect(selection.label).toBe('index.html');
  expect(uploadRootError(selection, './')).toBeUndefined();
  expect(uploadRootError(selection, 'apps/site')).toContain('apps/site');
  const facts = await collectUploadAnalysisFiles(selection, new AbortController().signal);
  expect(facts).toEqual([
    { path: 'Site version 2.css', size: 7 },
    { path: 'index.html', size: 6 },
    { path: 'Grüße 2026.pdf', size: 3 },
    { path: 'package.json', size: 2, content: '{}' },
  ]);
  const progress = vi.fn();
  const archive = await packProjectUpload(selection, progress);
  expect(archive.name).toBe('project-files.zip');
  const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  expect(Object.keys(entries)).toEqual(files.map((file) => file.name));
  expect(entries['Grüße 2026.pdf']).toEqual(new Uint8Array([0, 7, 255]));
  expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ percent: 18 }));
});

it('preserves a single PDF as public file storage', async () => {
  const files = [new File(['PDF'], 'Product sheet.pdf')];
  const selection = selectProjectUpload('files', files);
  expect(selection.label).toBe('Product sheet.pdf');
  expect(isLikelyFileStorageFolder(files)).toBe(true);
  const archive = await packProjectUpload(selection, vi.fn());
  expect(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer())))).toEqual(['Product sheet.pdf']);
});

it('rejects duplicate and unsafe names, missing folders and private env files before opening any stream', () => {
  const page = new File(['abc'], 'index.html');
  const stream = vi.spyOn(page, 'stream');
  expect(() => selectProjectUpload('files', [page, page])).toThrow('more than once');
  for (const name of ['../page', 'nested/page', 'bad\\name', 'bad\0name', 'C:/page', '.', '..', '.env.local']) {
    expect(() => selectProjectUpload('files', [page, new File([], name)])).toThrow();
  }
  expect(() => selectProjectUpload('folder', [page])).toThrow('folder structure');
  expect(() => selectProjectUpload('folder', [folderFile('root/index.html'), folderFile('other/index.html')])).toThrow('folder structure');
  expect(stream).not.toHaveBeenCalled();
});

it('keeps the selected folder and nested paths in the archive and detects a selected build root', async () => {
  const selection = selectProjectUpload('folder', [folderFile('dist/index.html'), folderFile('dist/assets/app.js')]);
  expect(selection).toMatchObject({ kind: 'folder', label: 'dist' });
  expect(await collectUploadAnalysisFiles(selection, new AbortController().signal)).toEqual([
    { path: 'index.html', size: 4 },
    { path: 'assets/app.js', size: 4 },
  ]);
  const archive = await packProjectUpload(selection, vi.fn());
  expect(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer())))).toEqual(['dist/index.html', 'dist/assets/app.js']);
});

it('recognizes a single ZIP and reuses the original archive without nesting it', async () => {
  const file = new File([zipSync({ 'build/index.html': strToU8('page') })], 'website.ZIP');
  const selection = selectProjectUpload('files', [file]);
  expect(selection.kind).toBe('zip');
  expect(await collectUploadAnalysisFiles(selection, new AbortController().signal)).toEqual([{ path: 'index.html', size: 4 }]);
  expect(await packProjectUpload(selection, vi.fn())).toBe(file);
  expect(() => selectProjectUpload('zip', [new File(['page'], 'index.html')])).toThrow();
});
