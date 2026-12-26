// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
import { SettingsOverviewPage } from '@/pages/SettingsOverviewPage';
import { sectionGuides, settingsDestinations } from './settings/sections';
import { ExpertModeProvider, TechnicalDetails } from './ExpertMode';
import { Field, PageIntro } from './ui';

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function preferences(userId = 'ada') {
  return (
    <MemoryRouter>
      <I18nProvider>
        <ExpertModeProvider key={userId} userId={userId}>
          <SettingsOverviewPage />
          <TechnicalDetails title="Diagnostics"><input aria-label="Draft" /></TechnicalDetails>
        </ExpertModeProvider>
      </I18nProvider>
    </MemoryRouter>
  );
}

it('starts simple, allows one-off details, preserves drafts and remembers the preference for only this account', async () => {
  const user = userEvent.setup();
  const view = render(preferences());
  const mode = () => screen.getByRole('switch', { name: 'Expert mode' });
  const details = () => screen.getByText('Diagnostics').closest('details')!;
  expect(mode().getAttribute('aria-checked')).toBe('false');
  expect(details().open).toBe(false);
  await user.click(screen.getByText('Diagnostics'));
  expect(details().open).toBe(true);
  await user.type(screen.getByLabelText('Draft'), 'my draft');
  await user.click(screen.getByText('Diagnostics'));
  expect(storage.size).toBe(0);
  await user.click(mode());
  expect(details().open).toBe(true);
  expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('my draft');
  view.rerender(preferences('ben'));
  expect(details().open).toBe(false);
  view.rerender(preferences());
  expect(mode().getAttribute('aria-checked')).toBe('true');
  await user.click(mode());
  view.unmount();
  render(preferences());
  expect(details().open).toBe(false);
});

it('syncs other tabs, ignores unrelated keys and resets on storage clear', () => {
  storage.set('shelter.expert.ada', 'invalid');
  render(preferences());
  const mode = screen.getByRole('switch');
  const sync = (key: string | null, newValue: string | null) =>
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue })); });
  expect(mode.getAttribute('aria-checked')).toBe('false');
  sync('shelter.expert.ben', '1');
  expect(mode.getAttribute('aria-checked')).toBe('false');
  sync('shelter.expert.ada', '1');
  expect(mode.getAttribute('aria-checked')).toBe('true');
  sync(null, null);
  expect(mode.getAttribute('aria-checked')).toBe('false');
});

it('works in German with blocked storage and explains how long the choice lasts', async () => {
  vi.stubGlobal('localStorage', {
    getItem(key: string) { if (key === LOCALE_STORAGE_KEY) return 'de'; throw Error('unavailable'); },
    setItem() { throw Error('unavailable'); },
  });
  render(preferences());
  const mode = screen.getByRole('switch', { name: 'Expertenmodus' });
  await userEvent.setup().click(mode);
  expect(mode.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain('bis zum Neuladen');
});

it('provides a description and a working destination for every setting', () => {
  render(preferences());
  const t = (en: string) => en;
  const guides = sectionGuides(t);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(settingsDestinations(t).length);
  for (const { key, to, label } of settingsDestinations(t)) {
    const link = links.find(item => item.getAttribute('href') === to)!;
    expect(link.textContent).toContain(label);
    expect(link.textContent).toContain(guides[key]);
  }
});

it('explains a field on hover and focus, handles Escape, and never submits the form or replaces the label', async () => {
  const user = userEvent.setup();
  const submitted = vi.fn();
  render(<I18nProvider>
    <form onSubmit={submitted}>
      <Field label="Port" help="The number your app listens on." hint="Example 3000" error="Check this value." />
    </form>
  </I18nProvider>);
  const input = screen.getByLabelText('Port');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('Check this value.');
  const help = screen.getByRole('button', { name: 'Help with Port' });
  await user.hover(help);
  const tip = await screen.findByRole('tooltip');
  expect(tip.textContent).toContain('your app listens');
  expect(help.getAttribute('aria-describedby')).toBe(tip.id);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  await user.unhover(help);
  await user.tab();
  expect(document.activeElement).toBe(help);
  expect(await screen.findByRole('tooltip')).toBeTruthy();
  await user.tab();
  expect(document.activeElement).toBe(input);
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  expect(submitted).not.toHaveBeenCalled();
});

it('supports a second tap to dismiss and keeps the page guide visible', async () => {
  storage.set(LOCALE_STORAGE_KEY, 'de');
  render(<I18nProvider><PageIntro title="Server" description="So viel Platz ist frei." help="Hier laufen deine Websites." /></I18nProvider>);
  const help = screen.getByRole('button', { name: 'Hilfe zu Server' });
  function tap() {
    fireEvent.pointerDown(help, { pointerType: 'touch' });
    fireEvent.pointerUp(help, { pointerType: 'touch' });
    fireEvent.click(help, { detail: 1 });
  }
  tap();
  expect((await screen.findByRole('tooltip')).textContent).toBe('Hier laufen deine Websites.');
  tap();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  expect(screen.getByText('So viel Platz ist frei.')).toBeTruthy();
});
