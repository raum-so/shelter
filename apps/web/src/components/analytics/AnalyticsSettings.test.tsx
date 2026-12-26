// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { AnalyticsConfig } from '@/api/analytics';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import { AnalyticsSettings } from './AnalyticsSettings';

afterEach(async () => {
  cleanup();
  // Radix restores focus on its next timer. Keep this jsdom window alive until then.
  await new Promise(resolve => setTimeout(resolve, 0));
  vi.unstubAllGlobals();
});

const config: AnalyticsConfig = {
  enabled: true,
  discovery: false,
  pages: ['/', '/pricing'],
  goals: [{ name: 'Checkout', method: 'GET', path: '/success', status: 200 }],
};

function open(mode: 'setup' | 'manage' | 'goal', settings = config, language = 'en', readOnly = false) {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? language : null });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const onSave = vi.fn<(next: AnalyticsConfig) => Promise<void>>().mockResolvedValue(undefined);
  const onReset = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <I18nProvider>
      <AnalyticsSettings hostname="studio.example" mode={mode} config={settings} readOnly={readOnly} onClose={onClose} onSave={onSave} onReset={onReset} />
    </I18nProvider>,
  );
  return { onSave, onReset, onClose, user };
}

it('discovers pages by default and only requires manual paths for conversions', async () => {
  const { user, onSave } = open('setup', { enabled: false, pages: [], goals: [] }, 'de');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('switch', { name: 'Seiten und Quellen erkennen' }).getAttribute('aria-checked')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Ziel hinzufügen' }));
  await user.type(screen.getByLabelText('Zielname'), 'Anmeldung');
  await user.type(screen.getByLabelText('Exakter Pfad'), '/success/');
  await user.click(screen.getByRole('button', { name: 'Ziel übernehmen' }));
  expect(onSave).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Webanalyse aktivieren' }));
  expect(onSave).toHaveBeenCalledWith({
    enabled: true, discovery: true, pages: [],
    goals: [{ name: 'Anmeldung', method: 'GET', path: '/success', status: 200 }],
  });
});

it('checks example paths and response codes locally without sending requests or example values', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { user, onSave } = open('goal');
  await user.type(screen.getByLabelText('Goal name'), 'Signup');
  const path = screen.getByLabelText('Exact path');
  await user.type(path, '/api/signup');
  expect(screen.getByRole('button', { name: 'Save goal' }).hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('radio', { name: 'POST request' }));
  await user.selectOptions(screen.getByLabelText('HTTP status'), '204');
  await user.click(screen.getByRole('button', { name: 'Test rule' }));
  const sample = screen.getByLabelText('Example POST path');
  await user.clear(sample);
  await user.type(sample, '/api/signup-extra');
  expect(screen.getByText('Does not count')).toBeTruthy();
  await user.clear(sample);
  await user.type(sample, '/api/signup/?source=demo');
  expect(screen.getByText('Counts as a goal hit')).toBeTruthy();
  const status = screen.getByLabelText('Status');
  await user.clear(status);
  await user.type(status, '400');
  expect(screen.getByText('Does not count')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save goal' }));
  expect(onSave).toHaveBeenCalledWith({
    ...config,
    goals: [...config.goals, { name: 'Signup', method: 'POST', path: '/api/signup', status: 204 }],
  });
});

it('rejects duplicate names and routes, reserved paths, and query strings', async () => {
  const { user, onSave } = open('goal');
  const save = screen.getByRole('button', { name: 'Save goal' });
  const name = screen.getByLabelText('Goal name');
  const path = screen.getByLabelText('Exact path');
  await user.type(name, 'checkout');
  await user.type(path, '/orders');
  expect(save.hasAttribute('disabled')).toBe(true);
  await user.type(name, ' started');
  for (const invalid of ['/success/', '/orders?id=123', '/_shelter/preview', '/healthz', '//other']) {
    await user.clear(path);
    await user.type(path, invalid);
    expect(save.hasAttribute('disabled')).toBe(true);
  }
  expect(onSave).not.toHaveBeenCalled();
});

it('keeps unsaved goal changes on a failed save and retries with the paused state', async () => {
  const { user, onSave } = open('manage');
  onSave.mockRejectedValueOnce(new Error('Please try again.'));
  await user.click(screen.getByRole('switch', { name: 'Collect statistics' }));
  await user.click(screen.getByRole('button', { name: 'Edit Checkout' }));
  await user.type(screen.getByLabelText('Goal name'), ' complete');
  await user.click(screen.getByRole('button', { name: 'Apply goal' }));
  const save = screen.getByRole('button', { name: 'Save changes' });
  await user.click(save);
  expect(await screen.findByText('Please try again.')).toBeTruthy();
  expect(onSave).toHaveBeenCalledWith({
    ...config, enabled: false,
    goals: [{ name: 'Checkout complete', method: 'GET', path: '/success', status: 200 }],
  });
  await user.click(screen.getByRole('button', { name: 'Remove Checkout complete' }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(onSave).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Save and delete hits' }));
  expect(onSave).toHaveBeenLastCalledWith({ ...config, enabled: false, goals: [] });
});

it('requires confirmation before clearing statistics, independently of saving', async () => {
  const { user, onReset, onSave } = open('manage');
  const clear = screen.getByRole('button', { name: 'Clear data' });
  await user.click(clear);
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  expect(onReset).not.toHaveBeenCalled();
  await user.click(clear);
  await user.click(screen.getByRole('button', { name: 'Clear statistics' }));
  expect(onReset).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});

it('preserves edits when dismissing a goal and can resume collection without changing existing goals', async () => {
  const { user, onClose, onSave } = open('manage', { ...config, enabled: false });
  await user.click(screen.getByRole('switch', { name: 'Collect statistics' }));
  await user.click(screen.getByRole('button', { name: 'Add goal' }));
  await user.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(onSave).toHaveBeenCalledWith(config);
});

it.each(['manage', 'goal', 'setup'] as const)('only allows confirmed data deletion for protected domains in %s mode', async mode => {
  const { user, onReset, onSave } = open(mode, { ...config, enabled: false }, 'de', true);
  expect(screen.getByText('Webanalyse pausiert')).toBeTruthy();
  expect(screen.getByText(/\/pricing/)).toBeTruthy();
  expect(screen.getByText('Checkout')).toBeTruthy();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Daten löschen', 'Schließen']);
  await user.click(screen.getByRole('button', { name: 'Daten löschen' }));
  expect(onReset).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Statistik löschen' }));
  expect(onReset).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});
