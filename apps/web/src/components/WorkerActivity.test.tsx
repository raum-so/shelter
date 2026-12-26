// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { WorkerActivity as Summary } from '@/types';
import { WorkerActivity } from './WorkerActivity';

afterEach(cleanup);

function view() {
  const created = new Date().toISOString();
  const job = {
    state: 'working',
    reason: null,
    startedAt: created,
    queuedAt: created,
    lastProgressAt: created,
    attempt: 1,
  } as const;
  const summary: Summary = {
    connected: true,
    working: 3,
    waiting: 1,
    oldestWaitMs: 2000,
    maximumWaitMs: 120_000,
    failedChecks: 1,
    restarts: 0,
    diskPressure: 0,
    oldestBackup: null,
    missingBackups: 1,
    operations: [
      {
        ...job,
        id: 'dep_123',
        kind: 'deployment',
        phase: 'checking',
        resource: { id: 'prj_demo', name: 'Nordlicht' },
      },
      {
        ...job,
        id: 'sbj_456',
        kind: 'backup',
        phase: 'backup',
        resource: { id: 'sb_demo', name: 'Accounts' },
      },
      {
        ...job,
        id: 'mjb_789',
        kind: 'model',
        phase: 'downloading',
        resource: { id: 'mdl_test', name: 'Infin8-AI/laya' },
      },
      { ...job, id: 'dep_987', kind: 'deployment', phase: 'queued', state: 'capacity', reason: 'memory' },
    ],
  };
  render(
    <MemoryRouter>
      <I18nProvider>
        <WorkerActivity summary={summary} />
      </I18nProvider>
    </MemoryRouter>,
  );
}

it('links the named task to its details and explains the current step without raw job IDs', async () => {
  view();
  expect(screen.getByRole('link', { name: 'Nordlicht' }).getAttribute('href')).toBe(
    '/projects/prj_demo/deployments/dep_123',
  );
  expect(screen.getByRole('link', { name: 'Accounts' }).getAttribute('href')).toBe('/services/sb_demo');
  expect(screen.getByRole('link', { name: 'Infin8-AI/laya' }).getAttribute('href')).toBe(
    '/services/models/mdl_test',
  );
  expect(screen.getByText(/Checking availability|Erreichbarkeit wird geprüft/)).toBeTruthy();
  expect(screen.getByText(/Saving encrypted backup|Verschlüsseltes Backup erstellen/)).toBeTruthy();
  expect(screen.getByText(/Downloading model|Modell wird geladen/)).toBeTruthy();
  expect(screen.getByText(/Waiting for free memory|Wartet auf freien Arbeitsspeicher/)).toBeTruthy();
  expect(screen.queryByText(/dep_987|mjb_789/)).toBeNull();
  const toggle = screen.getByText(/Last 24 hours|Letzte 24 Stunden/);
  await userEvent.click(toggle);
  expect(toggle.closest("details")?.open).toBe(true);
  expect(screen.getByText(/Longest wait|Längste Wartezeit/)).toBeTruthy();
});
