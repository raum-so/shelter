// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import type { ApiTokenSummary } from '@/types';
import { AgentConnections } from './AgentConnections';

const projectId = 'prj_' + '1'.repeat(32);
const agent: ApiTokenSummary = {
  id: 'tok_' + '2'.repeat(32), name: 'Codex', scopes: ['agent:read'], displayHint: '',
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString(),
  lastUsedAt: null, projectIds: [projectId],
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach(client => client.clear());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function panel(pair = true, tokens: ApiTokenSummary[] = [], initialPath?: string) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  client.setQueryData(['api-tokens'], tokens);
  client.setQueryData(['projects'], [{ id: projectId, name: 'Site' }, { id: 'prj_other', name: 'Other' }]);
  client.setQueryData(['models'], {models:[{id:'mdl_qa',desired:{repository:'example/tiny'}}]});
  client.setQueryData(['supabase-instances'], { instances: [{ id: 'sb_sample', name: 'Sample DB' }] });
  vi.spyOn(api, 'apiTokens').mockResolvedValue(tokens);
  const grant = vi.spyOn(api, 'grantAgent').mockResolvedValue({ apiToken: agent });
  const reveal = vi.fn();
  const revoke = vi.fn();
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[initialPath ?? (pair ? '/settings/api?agent=pair' : '/settings/api')]}>
      <I18nProvider>
        <AgentConnections revoke={revoke} revoking={false} reveal={reveal} />
      </I18nProvider>
    </MemoryRouter>
  </QueryClientProvider>);
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  return { user, grant, reveal, revoke, click };
}

it('opens the installation instructions from search without starting authorization', async () => {
  const { grant } = panel(false, [], '/settings/api#codex');
  const summary = screen.getByText('Install the Codex plugin');
  expect(summary.closest('details')?.open).toBe(true);
  expect(screen.getByRole('link', { name: 'Download plugin' })).toBeDefined();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(grant).not.toHaveBeenCalled();
});

it('copies only the two installation commands and links the local marketplace download', async () => {
  const { user, click } = panel(false);
  await user.click(screen.getByText('Install the Codex plugin'));
  expect(screen.getByRole('link', { name: 'Download plugin' }).getAttribute('href')).toBe('/api/settings/agents/plugin');
  await click('Copy commands');
  expect(await navigator.clipboard.readText()).toBe('codex plugin marketplace add .\ncodex plugin add shelter@shelter-tools');
});

it('opens browser consent directly and reviews both future access grants independently', async () => {
  const requestId = 'oauth_' + '1'.repeat(32);
  const { user, click, grant } = panel(false, [], '/settings/api?agent=oauth&request=' + requestId);
  expect(screen.queryByLabelText('Pairing code')).toBeNull();
  expect(screen.queryByText(/Step 2 of 3/)).toBeNull();
  expect(screen.getByText('Connect Codex')).toBeDefined();
  const projects = screen.getByRole('checkbox', { name: 'All current and future projects' });
  const databases = screen.getByRole('checkbox', { name: 'All current and future databases' });
  expect(projects.getAttribute('aria-checked')).toBe('false');
  expect(databases.getAttribute('aria-checked')).toBe('false');
  await user.click(projects);
  expect(databases.getAttribute('aria-checked')).toBe('false');
  await user.click(databases);
  expect(projects.getAttribute('aria-checked')).toBe('true');
  expect(databases.getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  await user.type(screen.getByLabelText('Current administrator password'), crypto.randomUUID());
  await click('Grant access');
  expect(grant.mock.calls[0]?.[0]).toMatchObject({
    oauthRequest: requestId, allProjects: true, allInstances: true, projectIds: [], instanceIds: [], permissions: []
  });
});

it('opens the pairing link with no write grants and shares only selected resources', async () => {
  const { user, grant, reveal, click } = panel();
  const code = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
  expect(screen.getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true);
  await user.type(screen.getByLabelText('Pairing code'), code);
  await click('Continue');
  expect(screen.getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('checkbox', { name: /Site/ }));
  await click('Continue');
  expect(screen.getByText('Read status and build logs')).toBeDefined();
  await user.type(screen.getByLabelText('Current administrator password'), crypto.randomUUID());
  await click('Grant access');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const request = grant.mock.calls[0]![0];
  expect(request.access).toBe('agent');
  expect(request.deviceCode === code.toUpperCase()).toBe(true);
  expect(request.permissions).toEqual([]);
  expect(request.projectIds).toEqual([projectId]);
  expect(request.instanceIds).toEqual([]);
  expect(request.expiresInDays).toBe(30);
  expect(reveal).not.toHaveBeenCalled();
});

it('clears expired codes and shows a retry path without revealing a bearer', async () => {
  const { user, grant, reveal, click } = panel();
  grant.mockRejectedValueOnce(new ApiError('Rejected', 400, { code: 'INVALID_DEVICE_CODE' }));
  await user.type(screen.getByLabelText('Pairing code'), crypto.randomUUID().replaceAll('-', '').slice(0, 10));
  await click('Continue');
  await user.click(screen.getByRole('checkbox', { name: /Site/ }));
  await click('Continue');
  await user.type(screen.getByLabelText('Current administrator password'), crypto.randomUUID());
  await click('Grant access');
  expect(await screen.findByText(/Invalid or expired code/)).toBeDefined();
  expect((screen.getByLabelText('Pairing code') as HTMLInputElement).value).toBe('');
  expect(reveal).not.toHaveBeenCalled();
});

it('offers scoped service profiles and removes model access when changing profile', async()=>{
  const {user,click}=panel();
  await user.selectOptions(screen.getByLabelText('Connection method'),'manual');
  await click('Continue');
  await user.click(screen.getByText('Customize permissions'));
  const profile=screen.getByLabelText('Permissions');
  const enabled=(name:string)=>screen.getByRole('checkbox',{name}).getAttribute('aria-checked')==='true';
  await user.selectOptions(profile,'models');
  expect(screen.getByRole('group',{name:'AI models'})).toBeDefined();
  await user.click(screen.getByRole('checkbox',{name:/example\/tiny/}));
  for (const name of ['Deploy to production','Check, install and stop models','Connect models to apps','Run model examples']) expect(enabled(name)).toBe(true);
  for (const name of ['Delete projects','Delete models','Restore databases','Set variables']) expect(enabled(name)).toBe(false);
  await user.selectOptions(profile,'database');
  expect(screen.queryByRole('checkbox',{name:/example\/tiny/})).toBeNull();
  expect(screen.getByRole('button',{name:'Continue'}).hasAttribute('disabled')).toBe(true);
  for (const name of ['Deploy to production','Set variables','Manage databases and backups']) expect(enabled(name)).toBe(true);
  for(const name of ['Manage domains and DNS','Restore databases','Copy backups to saved external storage','Run model examples','Delete projects']) expect(enabled(name)).toBe(false);
  await user.selectOptions(profile,'observer');
  expect(enabled('Deploy to production')).toBe(false);
});
it('keeps copying an archive separate from restoring or configuring databases', async () => {
  const { user, click } = panel();
  await user.selectOptions(screen.getByLabelText('Connection method'), 'manual');
  await click('Continue');
  await user.click(screen.getByRole('checkbox', {name:/Sample DB/}));
  await user.click(screen.getByText('Customize permissions'));
  const copy=screen.getByRole('checkbox',{name:'Copy backups to saved external storage'});
  const database=screen.getByRole('checkbox',{name:'Manage databases and backups'});
  expect(copy.getAttribute('aria-checked')).toBe('false');
  await user.click(copy);
  expect(database.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('checkbox',{name:'Restore databases'}).getAttribute('aria-checked')).toBe('false');
  await user.click(database);
  expect(copy.getAttribute('aria-checked')).toBe('false');
});

it('requires explicit restore permission and reveals a manual token only once', async () => {
  const { user, grant, reveal, click } = panel();
  const value = crypto.randomUUID();
  grant.mockResolvedValueOnce({ apiToken: agent, secret: value });
  await user.selectOptions(screen.getByLabelText('Connection method'), 'manual');
  await click('Continue');
  await user.click(screen.getByRole('checkbox', { name: /Sample DB/ }));
  await user.click(screen.getByText('Customize permissions'));
  await user.click(screen.getByRole('checkbox', { name: 'Restore databases' }));
  expect(screen.getByRole('checkbox', { name: 'Manage databases and backups' }).getAttribute('aria-checked')).toBe('true');
  await click('Continue');
  await user.type(screen.getByLabelText('Current administrator password'), crypto.randomUUID());
  await click('Create token');
  await waitFor(() => expect(reveal.mock.calls.length).toBe(1));
  expect(reveal.mock.calls[0]?.[1] === value).toBe(true);
  const request = grant.mock.calls[0]![0];
  expect(request.deviceCode).toBeUndefined();
  expect(request.instanceIds).toEqual(['sb_sample']);
  expect(request.permissions.sort()).toEqual(['agent:restore','agent:supabase']);
});

it('separates agent and personal tokens and confirms revocation in German', async () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? 'de' : null });
  const { revoke, click } = panel(false, [agent, { ...agent, name: 'Personal', scopes: ['projects:read'] }]);
  expect(screen.getByText('KI-Agenten')).toBeDefined();
  expect(screen.queryByText('Personal')).toBeNull();
  await click('Widerrufen');
  expect(revoke).not.toHaveBeenCalled();
  await click('Zugriff widerrufen');
  expect(revoke).toHaveBeenCalledWith(agent.id);
});
