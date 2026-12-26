// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/api/client';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import type { Domain } from '@/types';
import { DomainForwardingSettings } from './DomainForwardingSettings';

const main: Domain = { id: 'main', hostname: 'site.example', status: 'active' };
const www: Domain = { id: 'www', hostname: 'www.site.example', status: 'active' };
const client: Domain = { id: 'client', hostname: 'client.example', connection: 'external', status: 'active' };
const pending: Domain = { id: 'waiting', hostname: 'pending.example', status: 'pending' };
const direct = { primaryDomainId: null, redirectDomainIds: [] };
const current = { primaryDomainId: main.id, redirectDomainIds: [www.id] };
const forwarding = [{ ...main, isPrimary: true }, { ...www, redirectToDomainId: main.id }, client];

function setup(domains: Domain[], language = 'en') {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? language : null });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const save = vi.spyOn(api, 'saveDomainForwarding').mockResolvedValue({ ok: true });
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient()}><I18nProvider>
    <DomainForwardingSettings projectId="p" domains={domains} />
  </I18nProvider></QueryClientProvider>);
  return { user, save };
}

afterEach(async () => {
  cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('previews the redirect and includes only explicitly selected customer domains', async () => {
  const { user, save } = setup([main, www, client, pending], 'de');
  await user.click(screen.getByRole('button', { name: 'Hauptdomain wählen' }));
  expect(screen.getByRole('button', { name: 'Speichern' }).hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Hauptdomain aufheben' })).toBeNull();
  await user.selectOptions(screen.getByLabelText('Ziel'), main.id);
  expect(screen.queryByText(pending.hostname)).toBeNull();
  expect(screen.getByText('https://site.example/success?ref=mail')).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: www.hostname }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('checkbox', { name: /client.example/ }).getAttribute('aria-checked')).toBe('false');
  await user.click(screen.getByRole('checkbox', { name: /client.example/ }));
  await user.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('p', direct, { ...current, redirectDomainIds: ['client', 'www'] }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('changes the destination without redirecting it to itself or adding another customer', async () => {
  const { user, save } = setup(forwarding);
  await user.click(screen.getByRole('button', { name: 'Edit redirects' }));
  expect(screen.getByRole('button', { name: 'Save changes' }).hasAttribute('disabled')).toBe(true);
  await user.selectOptions(screen.getByLabelText('Destination'), www.id);
  expect(screen.queryByRole('checkbox', { name: www.hostname })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('p', current, { primaryDomainId: 'www', redirectDomainIds: ['main'] }));
});

it('does not send traffic to a new external destination by default and reports stale edits', async () => {
  const { user, save } = setup(forwarding);
  save.mockRejectedValueOnce(new ApiError('conflict', 409));
  await user.click(screen.getByRole('button', { name: 'Edit redirects' }));
  await user.selectOptions(screen.getByLabelText('Destination'), client.id);
  expect(screen.getAllByRole('checkbox').every(box => box.getAttribute('aria-checked') === 'false')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/These domains changed/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(save).toHaveBeenCalledOnce();
});

it('can turn forwarding off even when the previous destination is unavailable', async () => {
  const { user, save } = setup([{ ...main, isPrimary: true, status: 'pending' }, { ...www, redirectToDomainId: main.id }]);
  expect(screen.getByText(/Destination unavailable/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Edit redirects' }));
  await user.selectOptions(screen.getByLabelText('Destination'), '');
  await user.click(screen.getByRole('button', { name: 'Remove primary domain' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('p', current, direct));
});

it('offers no forwarding while there are no active hosts', () => {
  setup([pending]);
  expect(screen.queryByRole('button')).toBeNull();
});
