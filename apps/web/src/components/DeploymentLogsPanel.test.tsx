// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { I18nProvider } from '../i18n';
import { DeploymentLogsPanel } from './DeploymentLogsPanel';
import { TooltipProvider } from './ui/tooltip';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(status: 'building' | 'ready' | 'failed') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const output = (state: typeof status) => (
    <QueryClientProvider client={client}>
      <I18nProvider>
        <TooltipProvider>
          <DeploymentLogsPanel deployment={{ id: 'dep_test', status: state }} />
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(output(status));
  return () => view.rerender(output('ready'));
}

it('pages archived output by the last log ID and keeps browsing scoped to that deployment', async () => {
  const first = Array.from({ length: 1_000 }, (_, i) => ({ id: i + 41, message: 'Output ' + i }));
  const fetchLogs = vi.fn()
    .mockResolvedValueOnce(Response.json({ logs: first }))
    .mockResolvedValueOnce(Response.json({ logs: [{ id: 1055, message: 'Build complete' }] }));
  vi.stubGlobal('fetch', fetchLogs);
  open('ready');
  fireEvent.click(await screen.findByRole('button', { name: /Next/ }));
  expect(await screen.findByText('Build complete')).toBeTruthy();
  expect(fetchLogs).toHaveBeenLastCalledWith('/api/deployments/dep_test/logs?after=1040', expect.anything());
  expect(screen.queryByText(/Output 999/)).toBeNull();
  expect(screen.queryByText(/Follow live/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
  expect(await screen.findByText(/Output 999/)).toBeTruthy();
  expect(fetchLogs).toHaveBeenCalledTimes(2);
});

it('keeps following a full live buffer and reloads the final log if status arrives before the last event', async () => {
  let source: EventSource;
  const close = vi.fn();
  vi.stubGlobal('EventSource', class {
    constructor() { source = this as unknown as EventSource; }
    addEventListener() {}
    close = close;
  });
  const read = vi.spyOn(api, 'deploymentLogs')
    .mockResolvedValueOnce({ content: 'Starting', lastId: 1 })
    .mockResolvedValueOnce({ content: 'Starting\nFinal state', lastId: 505 });
  const finish = open('building');
  await screen.findByText('Starting');
  const log = screen.getByRole('region', { name: 'Deployment logs' });
  let height = 750;
  Object.defineProperty(log, 'scrollHeight', { get: () => height });
  const emit = (id: number) => source.onmessage?.(new MessageEvent('message', {
    data: JSON.stringify({ id, message: 'Line ' + id }),
  }));
  act(() => { for (let id = 2; id <= 501; id++) emit(id); });
  expect(log.scrollTop).toBe(750);
  height = 825;
  act(() => { emit(502); });
  expect(log.scrollTop).toBe(825);
  finish();
  await waitFor(() => expect(log.textContent).toContain('Final state'));
  expect(read).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
  expect(log.textContent).not.toContain('Line 502');
});

it('keeps failure output compact when there are no details', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ logs: [] })));
  open('failed');
  expect(await screen.findByText('No further details are available.')).toBeTruthy();
  expect(screen.queryByRole('region', {name:'Deployment logs'})).toBeNull();
});

it('highlights a single failure and keeps the remaining output accessible', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ logs: [
    {id: 1, message: 'No errors yet'}, {id: 2, message: 'Error: build script missing'}, {id: 3, message: 'Build failed'},
  ] })));
  open('failed');
  expect(await screen.findByText('Error: build script missing')).toBeTruthy();
  expect(screen.queryByText(/Build failed/)).toBeNull();
  fireEvent.click(screen.getByText('View full log'));
  expect(await screen.findByText(/Build failed/)).toBeTruthy();
});
