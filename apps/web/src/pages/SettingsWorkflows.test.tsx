// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import type { SmtpState } from '../api/smtp-types';
import { I18nProvider } from '../i18n';
import { DEFAULT_BRANDING, setBranding } from '../lib/brand';
import type { ControlPlaneUpdateState } from '../types';
import { ApiSettingsPage } from './ApiSettingsPage';
import { BrandingPage } from './BrandingPage';
import { SettingsPage } from './SettingsPage';
import { SetupPage } from './SetupPage';
import { SmtpPage } from './SmtpPage';
import { UpdatesPage } from './UpdatesPage';

let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'en' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
});

afterEach(async () => {
  cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  setBranding({ profile: DEFAULT_BRANDING, revision: '' });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const router = createMemoryRouter([
    { path: '/setup/:step?', element: <SetupPage /> },
    { path: '/settings/api', element: <ApiSettingsPage /> },
    { path: '/settings/smtp', element: <SmtpPage /> },
    { path: '/settings/branding', element: <BrandingPage /> },
    { path: '/settings/security', element: <SettingsPage section="security" /> },
    { path: '/settings/updates', element: <UpdatesPage /> },
  ], { initialEntries: [path] });
  render(
    <I18nProvider>
      <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>
    </I18nProvider>,
  );
  return userEvent.setup();
}

it('counts only required setup steps and keeps setup navigation separate from settings', async () => {
  client.setQueryData(['overview'], { system: { workerOnline: true }, stats: { running: 1 } });
  client.setQueryData(['cloudflare-settings'], {
    connected: true, panelDomain: 'panel.example.org', accounts: [],
    accessProtection: { status: 'confirmed_by_admin', confirmedHostname: 'panel.example.org' },
  });
  client.setQueryData(['github-settings'], { connected: false, installations: [] });
  const user = open('/setup');
  expect(screen.getByRole('progressbar', { name: '4 of 4 required steps complete' }).getAttribute('aria-valuenow')).toBe('100');
  expect(screen.getByText('Your Shelter is ready')).toBeTruthy();
  await user.click(screen.getByRole('link', { name: 'Open', description: 'Connect GitHub' }));
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Continue without GitHub' }).getAttribute('href')).toBe('/setup/project');
  expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
});

it('keeps the first deployment accessible when the optional GitHub check fails', async () => {
  vi.spyOn(api, 'github').mockRejectedValue(new Error('offline'));
  client.setQueryData(['overview'], { system: { workerOnline: true }, stats: { running: 0 } });
  client.setQueryData(['cloudflare-settings'], { connected: false, panelDomain: null, accounts: [] });
  open('/setup');
  await screen.findByText(/GitHub status is unavailable/);
  expect(screen.getByRole('link', { description: 'Deploy your first project' }).getAttribute('href')).toBe('/setup/project');
});

it('protects the one-time recovery view even if the status refresh fails', async () => {
  client.setQueryData(['mfa'], { enabled: false, recoveryCodesRemaining: 0 });
  vi.spyOn(api, 'mfaStatus').mockRejectedValue(new Error('offline'));
  vi.spyOn(api, 'securityEvents').mockResolvedValue({ events: [] });
  vi.spyOn(api, 'setupMfa').mockResolvedValue({ secret: '', qrCode: '/demo-placeholder', uri: '' });
  vi.spyOn(api, 'enableMfa').mockResolvedValue({ recoveryCodes: ['placeholder'] });
  const user = open('/settings/security');
  fireEvent.submit(screen.getByRole('button', { name: 'Set up authenticator' }).closest('form')!);
  const activate = await screen.findByRole('button', { name: 'Enable protection' });
  fireEvent.submit(activate.closest('form')!);
  await screen.findByText('Save your recovery codes');
  await waitFor(() => expect(client.getQueryState(['mfa'])?.status).toBe('error'));
  await user.click(screen.getByRole('link', { name: 'Updates' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(dialog.getByText('Save your recovery codes first')).toBeTruthy();
  await user.click(dialog.getByRole('button', { name: 'Stay on this page' }));
  expect(screen.getByRole('button', { name: 'I saved these codes' })).toBeTruthy();
});

it('preserves an SMTP draft during polling and blocks writes under a changed revision', async () => {
  const original: SmtpState = {
    configuration: { enabled: true, provider: 'custom', host: 'smtp.example.org', port: 465,
      user: 'demo', fromName: 'Demo', fromEmail: 'demo@example.org', passwordConfigured: true, revision: 'one' },
    verified: true, configured: true, revision: 'one', instances: [],
  };
  client.setQueryData(['smtp'], original);
  client.setQueryData(['session'], { user: { email: 'demo@example.org' } });
  const save = vi.spyOn(api, 'saveSmtp');
  const user = open('/settings/smtp');
  const host = screen.getByLabelText('SMTP hostname') as HTMLInputElement;
  const credential = screen.getByLabelText('Password / API key') as HTMLInputElement;
  expect(credential.required).toBe(false);
  await user.type(host, '.test');
  expect(credential.required).toBe(true);
  await act(() => {
    client.setQueryData(['smtp'], { ...original, revision: 'two', configuration: { ...original.configuration, host: 'new.example.org' } });
  });
  await screen.findByText('The saved settings changed');
  expect(host.value).toBe('smtp.example.org.test');
  expect(screen.getByRole('button', { name: 'Save SMTP settings' }).hasAttribute('disabled')).toBe(true);
  fireEvent.submit(host.form!);
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  expect(host.value).toBe('new.example.org');
  expect(credential.required).toBe(false);
});

it('keeps the approved release pinned and blocks confirmation when polling changes the release', async () => {
  const initial: ControlPlaneUpdateState = {
    currentVersion: '1.0.0', release: { tag: 'v1.1.0', version: '1.1.0', notes: '', publishedAt: '2026-01-01' },
    checkedAt: null, updateAvailable: true, updaterReady: true, releaseInstallation: true, workerOnline: true, job: null,
  };
  client.setQueryData(['control-plane-updates'], initial);
  const user = open('/settings/updates');
  await user.click(screen.getByRole('button', { name: 'Update to 1.1.0' }));
  await act(() => {
    client.setQueryData(['control-plane-updates'], { ...initial, release: { ...initial.release, tag: 'v1.2.0', version: '1.2.0' } });
  });
  await screen.findByText('Update no longer available');
  const dialog = within(screen.getByRole('dialog', { name: 'Update Shelter to 1.1.0' }));
  expect(dialog.getByRole('checkbox').hasAttribute('disabled')).toBe(true);
  expect(dialog.getByRole('button', { name: 'Start update' }).hasAttribute('disabled')).toBe(true);
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('button', { name: 'Update to 1.2.0' })).toBeTruthy();
});

it('validates token names and explains why a project-specific token is unavailable without projects', async () => {
  client.setQueryData(['api-tokens'], []);
  client.setQueryData(['projects'], []);
  const user = open('/settings/api');
  await user.click(screen.getByRole('button', { name: 'Create token' }));
  await user.type(screen.getByLabelText('Token name'), 'a');
  expect(screen.getByText('Use at least two characters.')).toBeTruthy();
  await user.selectOptions(screen.getByLabelText('Access'), 'domains');
  expect(screen.getByLabelText('Project').hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('No available projects')).toBeTruthy();
});

it('previews the edited palette and prevents saving unreadable colors', async () => {
  client.setQueryData(['branding-settings'], { profile: DEFAULT_BRANDING, revision: 'original' });
  open('/settings/branding');
  const background = document.getElementById('brand-dark-background')!;
  fireEvent.change(background, { target: { value: DEFAULT_BRANDING.dark.foreground } });
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Dark' }).getAttribute('aria-selected')).toBe('true'));
  expect(screen.getByText('Increase text contrast to 4.5:1')).toBeTruthy();
  const save = screen.getByRole('button', { name: 'Save branding' });
  expect(save.hasAttribute('disabled')).toBe(true);
  fireEvent.change(background, { target: { value: '#010101' } });
  expect(save.hasAttribute('disabled')).toBe(false);
});
