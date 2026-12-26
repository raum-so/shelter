// @vitest-environment jsdom
import { File as NodeFile } from 'node:buffer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync } from 'fflate';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { I18nProvider, LOCALE_STORAGE_KEY } from '../i18n';
import { UploadProjectSourcePage } from '../pages/UploadProjectSourcePage';
import { NewProjectPage } from '../pages/NewProjectPage';
import { ProjectSourceUpload } from './ProjectSourceUpload';

beforeEach(() => {
  // jsdom's File lacks stream(), which is used by the real archive writer.
  vi.stubGlobal('File', NodeFile);
  vi.stubGlobal('localStorage', { getItem: () => 'en' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(api, 'analyzeProject').mockResolvedValue({ fingerprint: 'test', applications: [], recommendedApplicationId: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openReplacement(root = '.') {
  const onDirtyChange = vi.fn();
  render(
    <I18nProvider>
      <ProjectSourceUpload
        projectId="site"
        projectName="Site"
        onClose={vi.fn()}
        onQueued={vi.fn()}
        currentRootDirectory={root}
        onDirtyChange={onDirtyChange}
      />
    </I18nProvider>,
  );
  return { onDirtyChange, user: userEvent.setup() };
}

it('creates an upload project with loose files and an explicit HTML homepage, preserving the original on disk', async () => {
  vi.spyOn(api, 'github').mockRejectedValue(new Error('offline'));
  const create = vi.spyOn(api, 'createUploadProject').mockResolvedValue({
    id: 'landing', name: 'landing', status: 'deploying', sourceType: 'upload',
  });
  const router = createMemoryRouter([
    { path: '/', element: <NewProjectPage /> },
    { path: '/projects/landing', element: <h1>Landing project</h1> },
  ]);
  const user = userEvent.setup();
  render(
    <I18nProvider>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nProvider>,
  );
  await user.click(screen.getByRole('tab', { name: 'Upload' }));
  const input = screen.getByLabelText('Choose files');
  expect(input.hasAttribute('hidden')).toBe(true);
  expect(input.hasAttribute('multiple')).toBe(true);
  expect(input.hasAttribute('webkitdirectory')).toBe(false);
  expect(input.hasAttribute('accept')).toBe(false);
  const page = new File(['page'], 'landing.htm');
  await user.upload(input, [page, new File(['style'], 'main.css')]);
  expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('landing');
  const submit = screen.getByRole('button', { name: 'Create project' });
  expect(submit.hasAttribute('disabled')).toBe(true);
  expect(api.analyzeProject).not.toHaveBeenCalled();
  await user.click(screen.getByRole('checkbox', { name: 'Use as index.html' }));
  await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
  await user.click(submit);
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const [metadata, archive] = create.mock.calls[0]!;
  expect(metadata).toMatchObject({ sourceLabel: 'landing.htm', name: 'landing' });
  expect(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer())))).toEqual(['index.html', 'main.css']);
  expect(page.name).toBe('landing.htm');
  expect(vi.mocked(api.analyzeProject).mock.calls.at(-1)?.[0]).toEqual([{ path: 'index.html', size: 4 }, { path: 'main.css', size: 5 }]);
  expect(await screen.findByRole('heading', { name: 'Landing project' })).toBeTruthy();
});

it('keeps an upload draft through failed background refreshes and retries', async () => {
  const project = { id: 'site', name: 'Site', sourceType: 'upload', status: 'live' };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['project', 'site'], project);
  vi.spyOn(api, 'project').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(project);
  const router = createMemoryRouter([{ path: '/projects/:id/upload', element: <UploadProjectSourcePage /> }], {
    initialEntries: ['/projects/site/upload'],
  });
  const user = userEvent.setup();
  render(<I18nProvider><QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider></I18nProvider>);
  await user.upload(screen.getByLabelText('Choose files'), new File(['html'], 'index.html'));
  await client.invalidateQueries({ queryKey: ['project', 'site'] });
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Upload & deploy' }).hasAttribute('disabled')).toBe(true);
  await user.click(retry);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Upload & deploy' }).hasAttribute('disabled')).toBe(false));
  expect(screen.getByText('index.html')).toBeTruthy();
});

it('applies picker validation to drops and keeps folders out of the flat file list', async () => {
  const { onDirtyChange } = openReplacement();
  const zone = screen.getByRole('group', { name: 'Upload area' });
  const file = new File(['html'], 'index.html');
  fireEvent.drop(zone, { dataTransfer: { files: [file], items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] } });
  expect(screen.getByText(/Folder picker/)).toBeTruthy();
  fireEvent.drop(zone, { dataTransfer: { files: [file, file] } });
  expect(screen.getByText('Check your selection')).toBeTruthy();
  expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  fireEvent.drop(zone, { dataTransfer: { files: [file, new File(['body {}'], 'style.css')] } });
  expect(screen.getByText('2 files')).toBeTruthy();
  expect(screen.queryByText('Check your selection')).toBeNull();
  await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
});

it('retries replacement with a new upload id and reuses only the local archive', async () => {
  const prepare = vi.spyOn(api, 'prepareArchiveUpload')
    .mockResolvedValueOnce({ uploadId: 'old', chunkSize: 1024, chunks: 1 })
    .mockResolvedValueOnce({ uploadId: 'new', chunkSize: 1024, chunks: 1 });
  const attach = vi.spyOn(api, 'attachUploadProjectSource').mockRejectedValue(new Error('Attachment failed'));
  const { user, onDirtyChange } = openReplacement();
  await user.upload(screen.getByLabelText('Choose files'), new File(['pdf'], 'Site guide.pdf'));
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await user.click(screen.getByRole('button', { name: 'Upload & deploy' }));
  await screen.findByText('Attachment failed');
  await user.click(screen.getByRole('button', { name: 'Upload & deploy' }));
  await waitFor(() => expect(attach).toHaveBeenCalledTimes(2));
  expect(attach.mock.calls).toEqual([['site', 'old', null], ['site', 'new', null]]);
  const archive = prepare.mock.calls[0]![0];
  expect(prepare.mock.calls[1]?.[0]).toBe(archive);
  expect(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer())))).toEqual(['Site guide.pdf']);
  await user.click(screen.getByRole('button', { name: 'Remove selection' }));
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByText('Attachment failed')).toBeNull();
});

it('blocks duplicate files and root conflicts, cancels stale analysis and restores folder and ZIP modes in German', async () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? 'de' : null });
  const { user } = openReplacement('apps/site');
  const file = new File(['page'], 'index.html');
  const input = screen.getByLabelText('Dateien auswählen');
  await user.upload(input, [file, file]);
  expect(screen.getByText(/kommt mehrfach vor/)).toBeTruthy();
  expect(api.analyzeProject).not.toHaveBeenCalled();
  await user.upload(input, file);
  expect(screen.getByText(/apps\/site/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Hochladen & deployen' }).hasAttribute('disabled')).toBe(true);
  const signal = vi.mocked(api.analyzeProject).mock.calls[0]?.[1];
  await user.click(screen.getByRole('radio', { name: 'Ordner' }));
  expect(signal?.aborted).toBe(true);
  expect(screen.getByLabelText('Projektordner auswählen').hasAttribute('webkitdirectory')).toBe(true);
  await user.click(screen.getByRole('radio', { name: 'ZIP' }));
  const zip = screen.getByLabelText('ZIP-Archiv auswählen');
  expect(zip.hasAttribute('multiple')).toBe(false);
  expect(zip.getAttribute('accept')).toContain('.zip');
});
