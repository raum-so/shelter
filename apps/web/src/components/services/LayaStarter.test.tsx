// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { api, ApiError } from '@/api/client';
import { I18nProvider } from '@/i18n';
import { LayaStarter } from './LayaStarter';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('keeps the key out of the model archive and reports insufficient capacity', async () => {
  const create = vi.spyOn(api, 'createUploadProject').mockRejectedValue(new ApiError('busy', 409, {code:'INFERENCE_CAPACITY_LOW'}));
  const user = userEvent.setup();
  render(<I18nProvider><MemoryRouter><QueryClientProvider client={new QueryClient()}><LayaStarter /></QueryClientProvider></MemoryRouter></I18nProvider>);
  await user.click(screen.getByText('Set up Laya'));
  const submit = screen.getByRole('button', {name:'Create project'});
  expect(submit.hasAttribute('disabled')).toBe(true);
  const input = screen.getByLabelText('Access key');
  const key = crypto.randomUUID().replaceAll('-', '');
  await user.type(input, key);
  await user.click(submit);
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(screen.getByRole('alert').textContent).toContain('too little capacity');
  const [meta, file] = create.mock.calls[0]!;
  expect(meta).toMatchObject({runtimeProfile:'inference-cpu',port:8000,healthcheckPath:'/health',buildType:'dockerfile'});
  const reader = new FileReader();
  const buffer = new Promise<ArrayBuffer>(resolve => { reader.onload = () => resolve(reader.result as ArrayBuffer); });
  reader.readAsArrayBuffer(file);
  const files = unzipSync(new Uint8Array(await buffer));
  expect(Object.keys(files).sort()).toEqual(['Dockerfile','fetch_model.py','requirements.txt','service.py']);
  for (const data of Object.values(files)) expect(strFromU8(data)).not.toContain(key);
});

it('generates a usable access key and discards it when the setup is closed', async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  render(<I18nProvider><MemoryRouter><QueryClientProvider client={new QueryClient()}><LayaStarter /></QueryClientProvider></MemoryRouter></I18nProvider>);
  await user.click(screen.getByText('Set up Laya'));
  await user.click(screen.getByRole('button', {name:'Generate and copy key'}));
  expect(write).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', {name:'Create project'}).hasAttribute('disabled')).toBe(false);
  await user.keyboard('{Escape}');
  await user.click(screen.getByText('Set up Laya'));
  expect((screen.getByLabelText('Access key') as HTMLInputElement).value).toBe('');
});
