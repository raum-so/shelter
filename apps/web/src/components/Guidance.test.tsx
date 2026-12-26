// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n';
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
