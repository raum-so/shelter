// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { Project } from '../types';
import { ExpertModeProvider } from '../components/ExpertMode';
import { ProjectPage } from './ProjectPage';

vi.mock('../components/services/SupabaseConnections', () => ({ SupabaseConnections: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(tab: string, data: Partial<Project> = {}, expert = false) {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'shelter.expert.test' && expert ? '1' : null });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData<Project>(['project', 'site'], {
    id: 'site', name: 'Site', sourceType: 'git', status: 'live', activeDeploymentId: 'live_release',
    domains: [], environmentKeys: [], deployments: [{ id: 'live_release', status: 'ready' }],
    ...data,
  });
  client.setQueryData(['github-settings'], { connected: true });
  client.setQueryData(['github-branches', 2, 3], [{ name: 'main' }, { name: 'next' }]);
  const router = createMemoryRouter([{ path: '/projects/:id', element: <ProjectPage /> }], {
    initialEntries: ['/projects/site?tab=' + tab],
  });
  render(
    <I18nProvider>
      <QueryClientProvider client={client}>
        <ExpertModeProvider userId="test"><RouterProvider router={router} /></ExpertModeProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
  return userEvent.setup();
}

it('keeps the visible deployment label in the accessible name and names the branch', () => {
  open('overview', {branch:'release'});
  const action = screen.getByRole('button', { name: 'Deploy latest from branch release' });
  expect(action.textContent?.trim()).toBe('Deploy latest');
});

it('keeps focus for the entire environment variable name while typing', async () => {
  const user = open('environment');
  await user.click(screen.getByRole('button', { name: 'Add variable' }));
  const input = screen.getByRole('textbox', { name: 'Variable 1 name' }) as HTMLInputElement;
  await user.type(input, 'feature_key');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('FEATURE_KEY');
});

it('retains the unsaved GitHub branch while the user visits another project tab', async () => {
  const user = open('settings', {
    github: { installationId: 2, repositoryId: 3, branch: 'main', autoDeploy: true, fullName: 'team/site' },
  });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Branch' }), 'next');
  await user.click(screen.getByRole('tab', { name: 'Overview' }));
  await user.click(screen.getByRole('tab', { name: 'Settings' }));
  expect((screen.getByRole('combobox', { name: 'Branch' }) as HTMLSelectElement).value).toBe('next');
});

it('does not advertise a pending public address, even when a forwarding domain is active', () => {
  open('overview', {
    domains: [
      { id: 'alias', hostname: 'alias.example', redirectToDomainId: 'main', status: 'active' },
      { id: 'main', hostname: 'pending.example', isPrimary: true, status: 'pending' },
    ],
  });
  expect(screen.queryByRole('link', { name: 'Visit' })).toBeNull();
  expect(screen.getByText(/The primary domain is inactive/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'live_rel' })).toBeNull();
  expect(screen.getByRole('link', { name: 'View details' }).getAttribute('href')).toBe('/projects/site/deployments/live_release');
});

it('keeps build details out of the default settings view and save accessible', async () => {
  const user = open('settings');
  expect(screen.queryByText('App resources')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save project' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Advanced settings' }));
  expect(screen.getByText('App resources')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Hide advanced settings' }));
  expect(screen.queryByText('Build and routing')).toBeNull();
});

it('shows the same version link with its identifier and opens build controls in expert mode', async () => {
  const user = open('overview', {}, true);
  expect(screen.getByRole('link', { name: 'live_rel' }).getAttribute('href')).toBe('/projects/site/deployments/live_release');
  expect(screen.getByText('Build settings').closest('details')?.open).toBe(true);
  await user.click(screen.getByRole('tab', { name: 'Settings' }));
  expect(screen.getByText('App resources')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Hide advanced settings' }));
  expect(screen.queryByText('App resources')).toBeNull();
});

it('changes the task description and help with the current project section', async () => {
  const user = open('overview');
  expect(screen.getByText(/Check which version is live/)).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: /Variables/ }));
  expect(screen.queryByText(/Check which version is live/)).toBeNull();
  expect(screen.getByText(/Saved changes take effect with the next publication/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Help with Site' })).toBeTruthy();
});

it('does not promise to apply variables on the next file upload', () => {
  open('environment', {
    sourceType: 'upload',
    deployments: [{ id: 'live_release', status: 'ready', runtimeKind: 'files' }],
  });
  expect(screen.getByText(/The files you publish here do not use them/)).toBeTruthy();
  expect(screen.getByText(/Saving leaves your files unchanged/)).toBeTruthy();
  expect(screen.queryByText(/Saved changes take effect with the next publication/)).toBeNull();
});
