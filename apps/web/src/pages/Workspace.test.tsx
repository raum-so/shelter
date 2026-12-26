// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Progress } from '@/components/ui/progress';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import type { Overview, Project, User } from '@/types';
import { DashboardPage } from './DashboardPage';
import { OverviewPage } from './OverviewPage';

const projects: Project[] = [
  {
    id: 'one', name: 'Frost', status: 'live', activeDeploymentId: 'running',
    currentDeployment: { id: 'failed-build', status: 'failed' },
    domains: [
      { id: 'alias', hostname: 'alias.example', status: 'active', redirectToDomainId: 'primary' },
      { id: 'primary', hostname: 'frost.example', status: 'active', isPrimary: true },
    ],
  },
  { id: 'two', name: 'Summer', status: 'deploying', repositoryUrl: 'https://github.com/example/shop',
    domains: [{ id: 'unverified', hostname: 'pending.example', status: 'pending' }] },
  { id: 'three', name: 'North', status: 'deletion_failed', activeDeploymentId: 'old', deletionStatus: 'failed' },
];

let client: QueryClient;
function setup(path = '/dashboard', pinnedProjectIds?: string[], account: User = { id: 'admin' }) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      if (key === LOCALE_STORAGE_KEY) return 'en';
      throw new Error('Storage unavailable');
    },
    setItem() { throw new Error('Storage unavailable'); },
  });
  vi.stubGlobal('scrollTo', () => {});
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['overview'], { projects, pinnedProjectIds, system: { workerOnline: true, tunnelConfigured: true } });
  client.setQueryData(['projects'], projects);
  client.setQueryData(['server-metrics', '1h'], { current: null, history: [] });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <ThemeProvider defaultTheme="light">
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<AppShell session={{ user: account, csrfToken: null }} />}>
                <Route path="/dashboard" element={<OverviewPage />} />
                <Route path="/projects" element={<DashboardPage />} />
                <Route path="/projects/one" element={<h1>Project details</h1>} />
                <Route path="/settings/security" element={<h1>Security settings</h1>} />
                <Route path="*" element={<div />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

afterEach(async () => {
  cleanup();
  client?.clear();
  await new Promise(resolve => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shows only a provided first name, links directly to upload and keeps pins optional', () => {
  setup('/dashboard', undefined, { name: 'Sofia Winter' });
  const title = screen.getByRole('heading', { level: 1 });
  expect(title.textContent).toContain(', Sofia.');
  expect(title.textContent).not.toContain('Winter');
  expect(screen.getByRole('link', { name: /Upload/ }).getAttribute('href')).toBe('/projects/new?source=upload');
  expect(screen.queryByRole('button', { name: /^Pin / })).toBeNull();
});

it('never derives a greeting from the account email', () => {
  setup('/dashboard', [], { email: 'private@example.org' });
  expect(screen.getByRole('heading', { level: 1 }).textContent).not.toContain('private');
});

it('updates the pinned folders and sidebar together without navigating', async () => {
  const user = setup('/dashboard', []);
  const setPin = vi.spyOn(api, 'setProjectPin').mockResolvedValueOnce({ pinnedProjectIds: ['two'] })
    .mockResolvedValueOnce({ pinnedProjectIds: [] });
  vi.spyOn(api, 'overview').mockImplementation(async () => ({
    ...client.getQueryData<Overview>(['overview']), projects, recentDeployments: [],
  }));
  await user.click(screen.getByRole('button', { name: 'Pin Summer to home', pressed: false }));
  expect(setPin).toHaveBeenCalledWith('two', true);
  const unpin = await screen.findByRole('button', { name: 'Unpin Summer', pressed: true });
  const sidebar = within(screen.getByRole('complementary'));
  expect(sidebar.getByRole('link', { name: 'Pinned project Summer' }).getAttribute('href')).toBe('/projects/two');
  expect(screen.queryByRole('link', { name: 'Open Frost' })).toBeNull();
  await user.click(unpin);
  expect(setPin).toHaveBeenCalledWith('two', false);
  expect(await screen.findByRole('link', { name: 'Open Frost' })).toBeTruthy();
  expect(sidebar.queryByRole('link', { name: 'Pinned project Summer' })).toBeNull();
});

it('keeps the previous pinned selection after a failed request and ignores stale project IDs', async () => {
  const user = setup('/projects?filter=pinned', ['missing', 'one']);
  const setPin = vi.spyOn(api, 'setProjectPin').mockRejectedValueOnce(new Error('offline'));
  expect(screen.queryByRole('link', { name: 'Summer' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Unpin Frost' }));
  expect(setPin).toHaveBeenCalledWith('one', false);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Unpin Frost', pressed: true }).hasAttribute('disabled')).toBe(false));
  expect(client.getQueryData<Overview>(['overview'])?.pinnedProjectIds).toEqual(['missing', 'one']);
  await user.click(screen.getByRole('button', { name: 'Grid view' }));
  expect(screen.getByRole('link', { name: 'Open Frost' })).toBeTruthy();
});

it('navigates from a failed build to filtered projects even when production is live', async () => {
  const user = setup();
  expect(screen.getByText('frost.example')).toBeTruthy();
  expect(screen.queryByText('Waiting for the first measurement.')).toBeNull();
  const metrics = screen.getByText('Server & connections');
  await user.click(metrics);
  expect(await screen.findByText('Waiting for the first measurement.')).toBeTruthy();
  await user.click(metrics);
  await waitFor(() => expect(screen.queryByText('Waiting for the first measurement.')).toBeNull());
  await user.click(screen.getByRole('link', { name: /Needs attention/ }));
  const filter = screen.getByLabelText('Filter projects') as HTMLSelectElement;
  expect(filter.value).toBe('attention');
  expect(screen.getByRole('link', { name: 'Frost' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'North' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Summer' })).toBeNull();
  expect(screen.getByRole('link', { name: 'frost.example' }).getAttribute('href')).toBe('https://frost.example');
  await user.selectOptions(filter, 'live');
  expect(screen.queryByRole('link', { name: 'North' })).toBeNull();
  await user.type(screen.getByRole('searchbox'), 'shop');
  expect(screen.getByText('No matching projects')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Reset filters' }));
  expect(screen.getByRole('link', { name: 'Summer' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Check domain' }).getAttribute('href')).toBe('/projects/two?tab=domains');
  await user.click(screen.getByRole('button', { name: 'Grid view' }));
  expect(screen.getByRole('link', { name: 'Open Summer' })).toBeTruthy();
});

it.each([
  ['codex', 'Codex'],
  ['MCP', 'Codex'],
  ['supabase', 'Services'],
  ['Hugging Face', 'AI model'],
  ['laya', 'AI model'],
  ['GGUF', 'AI model'],
])('finds the %s workflow without knowing the menu path', async (term, label) => {
  const user = setup();
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  await user.type(screen.getByRole('combobox'), term);
  expect(screen.getByRole('option', { selected: true }).textContent).toContain(label);
});

it('matches aliases in the quick search and navigates to the internal project', async () => {
  const user = setup();
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  const input = screen.getByRole('combobox', { name: 'Search workspace' });
  await user.type(input, 'ALIAS');
  const option = screen.getByRole('option', { name: /Frost/ });
  expect(input.getAttribute('aria-activedescendant')).toBe(option.id);
  await user.keyboard('{Enter}');
  expect(await screen.findByText('Project details')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(document.activeElement?.id).toBe('main-content'));
});

it('preserves local input shortcuts, restores focus on Escape and supports keyboard page selection', async () => {
  const user = setup('/projects');
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'k', metaKey: true });
  expect(screen.queryByRole('dialog')).toBeNull();
  const search = within(screen.getByRole('complementary')).getByRole('button', { name: 'Search…' });
  await user.click(search);
  await user.keyboard('xxxxxx');
  expect(screen.getByText('No matching projects or pages.')).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(search));
  await user.keyboard('{Meta>}k{/Meta}');
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('Projects');
  await user.keyboard('security{Enter}');
  expect(await screen.findByText('Security settings')).toBeTruthy();
});

it.each([
  ['/services/instance', 'Supabase service'],
  ['/studio/instance/launch', 'Supabase Studio'],
  ['/projects/missing/invalid', 'Page not found'],
])('sets the correct browser title for %s', (path, title) => {
  setup(path);
  expect(document.title).toBe(`${title} · Shelter`);
});

it('exposes determinate upload progress to assistive technology', () => {
  render(<Progress aria-label="Upload" value={7} max={12} />);
  const progress = screen.getByRole('progressbar', { name: 'Upload' });
  expect(progress.getAttribute('aria-valuenow')).toBe('7');
  expect(progress.getAttribute('aria-valuemax')).toBe('12');
});
