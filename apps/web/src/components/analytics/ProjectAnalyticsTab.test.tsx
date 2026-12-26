// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AnalyticsMetric, AnalyticsReport, DomainAnalytics } from '@/api/analytics';
import { api } from '@/api/client';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import type { Project } from '@/types';
import { ProjectAnalyticsTab } from './ProjectAnalyticsTab';
import { change, chartGeometry, hitsPerHundred, summarize } from './metrics';

const site = { id: 'public', status: 'active', hostname: 'site.example' };
const locked = { id: 'protected', status: 'active', hostname: 'private.example', passwordProtectionEnabled: true };
const project: Project = { id: 'studio', name: 'Studio', status: 'live', activeDeploymentId: 'live', domains: [site] };
const hour = 3600000;
const now = Date.UTC(2026, 8, 1, 12, 42);

function metric(path: string | null, goal: string | null, amount: number): AnalyticsMetric {
  return {
    key: String(goal) + String(path), method: 'GET', path, goal, status: 200, total: amount + 1, startedAt: now - 8 * hour,
    values: [amount, 1], comparableValues: [amount, 0], previousValues: [amount / 2, 0],
    comparableTotal: amount, previous: amount / 2, live: 1,
  };
}

function analytics(overrides: Partial<AnalyticsReport> = {}): DomainAnalytics {
  return {
    config: { enabled: true, pages: ['/'], goals: [{ name: 'Signup', path: '/success', method: 'GET', status: 200 }] },
    now, generation: 'current',
    report: {
      lastSampleAt: now, since: now - 8 * hour, changedAt: now - 8 * hour, coverage: 1, comparisonAvailable: true,
      buckets: [now - 2 * hour, now - hour], comparisonStart: now - 2 * hour - 60_000,
      series: [metric('/', null, 30), metric('/success', null, 8), metric('/success', 'Signup', 8)],
      deployments: [{ id: 'latest', at: now - hour, rollback: true }],
      ...overrides,
    },
  };
}

const setup: DomainAnalytics = {
  generation: '', config: { enabled: false, pages: ['/'], goals: [] }, report: null, now,
};

function open(data = project) {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? 'en' : null });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const user = userEvent.setup();
  const onOpenDomains = vi.fn();
  render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>
    <I18nProvider><ProjectAnalyticsTab project={data} onOpenDomains={onOpenDomains} /></I18nProvider>
  </QueryClientProvider></MemoryRouter>);
  return { user, onOpenDomains };
}

afterEach(async () => {
  cleanup();
  // Radix restores focus on its next timer. Keep this jsdom window alive until then.
  await new Promise(resolve => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('links to domain setup without querying a project that has no active deployment', async () => {
  const request = vi.spyOn(api, 'projectAnalytics').mockResolvedValue(setup);
  const { user, onOpenDomains } = open({ ...project, activeDeploymentId: null });
  await user.click(screen.getByRole('button', { name: 'Manage domains' }));
  expect(onOpenDomains).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
});

it('saves the first configuration, refreshes the report and keeps the selected goal across ranges', async () => {
  const request = vi.spyOn(api, 'projectAnalytics').mockResolvedValueOnce(setup).mockResolvedValue(analytics());
  const save = vi.spyOn(api, 'saveAnalytics').mockResolvedValue({ ok: true });
  const { user } = open();
  await user.click(await screen.findByRole('button', { name: 'Set up web analytics' }));
  await user.click(screen.getByRole('button', { name: 'Enable analytics' }));
  expect(save).toHaveBeenCalledWith('studio', 'public', '', { ...setup.config, enabled: true, discovery: true });
  expect(await screen.findByRole('img', { name: 'Page requests over time' })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Page requests 40/ })).toBeTruthy();
  expect(screen.getAllByRole('link', { name: /Rollback/ })[0]?.getAttribute('href')).toBe('/projects/studio/deployments/latest');
  await user.click(screen.getByRole('button', { name: /Signup/ }));
  expect(screen.getByRole('img', { name: 'Signup over time' })).toBeTruthy();
  expect(screen.getByText('22.5 hits per 100 page requests')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Previous period' }));
  expect(screen.getByText('21.1 hits per 100 page requests')).toBeTruthy();
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('Previous period · 4');
  expect(screen.getByRole('button', { name: /Page requests 38/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Signup/ }).textContent).toContain('8');
  await user.click(screen.getByRole('tab', { name: '24h' }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('studio', 'public', '24h', expect.anything()));
  expect(screen.getByRole('img', { name: 'Signup over time' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(screen.getByRole('img', { name: 'Goal hits over time' })).toBeTruthy();
});

it('prefers a public domain and permits erasure of paused statistics on protected domains', async () => {
  const paused = analytics();
  paused.config.enabled = false;
  const read = vi.spyOn(api, 'projectAnalytics').mockResolvedValueOnce(setup).mockResolvedValue(paused);
  const clear = vi.spyOn(api, 'clearAnalytics').mockResolvedValue({ ok: true });
  const { user } = open({ ...project, domains: [locked, site] });
  await screen.findByRole('button', { name: 'Set up web analytics' });
  expect(read).toHaveBeenCalledWith('studio', 'public', '7d', expect.anything());
  await user.selectOptions(screen.getByRole('combobox', { name: 'Domain' }), 'protected');
  await screen.findByText('Paused');
  expect(screen.queryByRole('button', { name: 'Add goal' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Analytics settings' }));
  expect(screen.queryByRole('switch')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Clear data' }));
  await user.click(screen.getByRole('button', { name: 'Clear statistics' }));
  expect(clear).toHaveBeenCalledWith('studio', 'protected', 'current');
});

it('explains a protected domain with no history without offering activation', async () => {
  vi.spyOn(api, 'projectAnalytics').mockResolvedValue(setup);
  open({ ...project, domains: [locked] });
  expect(await screen.findByText('Password protection is active')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set up web analytics' })).toBeNull();
});

it('shows stale collection and does not offer a comparison on incomplete periods', async () => {
  vi.spyOn(api, 'projectAnalytics').mockResolvedValue(analytics({
    lastSampleAt: now - 2 * hour, coverage: 0.1, comparisonStart: null, comparisonAvailable: false,
  }));
  open();
  expect(await screen.findByText('No recent measurements')).toBeTruthy();
  expect(screen.getByText('Partial data · 10% coverage')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Previous period' })).toBeNull();
});

it('distinguishes a new rule waiting for its first request from one already receiving hits', async () => {
  const goal = { ...metric('/success', 'Signup', 1), startedAt: now - hour };
  const pending = { ...goal, goal: 'Contact', key: 'other', path: '/contact', total: 0, values: [null, 0] };
  vi.spyOn(api, 'projectAnalytics').mockResolvedValue(analytics({
    series: [metric('/', null, 3), goal, pending], comparisonAvailable: false, comparisonStart: null,
  }));
  open();
  expect(await screen.findByText('First hit received')).toBeTruthy();
  expect(screen.getByText('Waiting for first hit')).toBeTruthy();
});

it('omits a misleading hit frequency for new goals and empty traffic or a page filter', () => {
  const goal = metric('/success', 'Signup', 10);
  expect(hitsPerHundred(goal, 10, goal.startedAt - 1)).toBeNull();
  expect(hitsPerHundred(goal, 0, now)).toBeNull();
  expect(hitsPerHundred({ ...goal, goal: null }, 10, now)).toBeNull();
  expect(hitsPerHundred({ ...goal, method: 'POST' }, 10, now)).toBe(110);
});

it('preserves gaps, excludes goal duplicates and never computes growth from zero', () => {
  const row = { ...metric('/', null, 4), values: [0, null, 4, 1] };
  const report = analytics({ buckets: [1, 2, 3, 4], series: [row, metric('/', 'Hit', 4)] }).report!;
  const pages = summarize(report, false);
  expect(pages.values).toEqual([0, null, 4, 1]);
  expect(pages.total).toBe(5);
  const chart = chartGeometry(pages.values, [12, 20, 2, 2]);
  expect(chart.paths.map(p => [p.first, p.last])).toEqual([[0, 0], [2, 3]]);
  expect(chart.y(20)).toBeGreaterThanOrEqual(0);
  expect(chart.reference).toBeTruthy();
  expect(change(100, 0, 'en')).toBeNull();
  expect(change(10, null, 'en')).toBeNull();
  expect(change(10, 5, 'en')).toBe('+100%');
});

it('searches discovered paths and separates referrers from tagged requests without changing totals', async () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => ({ dimension: 'page', value: '/post-' + i, total: 3 })),
    { dimension: 'referrer', value: 'example.com', total: 12 },
    { dimension: 'referrer', value: ':direct', total: 12 },
    { dimension: 'utm_campaign', value: 'spring-launch', total: 9 },
  ];
  vi.spyOn(api, 'projectAnalytics').mockResolvedValue(analytics({ traffic: { start: now - hour, rows } }));
  const { user } = open();
  expect(await screen.findByText('example.com')).toBeTruthy();
  expect(screen.getByText('Direct / unknown')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Next results' }));
  expect(screen.getByText('/post-7')).toBeTruthy();
  await user.type(screen.getByRole('searchbox'), 'post-1');
  expect(screen.getByText('/post-1')).toBeTruthy();
  expect(screen.queryByText('/post-7')).toBeNull();
  const select = screen.getByRole('combobox', { name: 'Group sources by' });
  await user.selectOptions(select, 'utm_campaign');
  expect(screen.getByText('spring-launch')).toBeTruthy();
  expect(screen.getByText('9 tagged requests')).toBeTruthy();
  expect(screen.queryByText('example.com')).toBeNull();
  await user.selectOptions(select, 'utm_term');
  expect(screen.getByText(/No requests with this UTM tag/)).toBeTruthy();
});
