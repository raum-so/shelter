import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, LOCALE_STORAGE_KEY } from '../i18n';
import type { BuildResourceState } from '../types';
import { BuildSettingsPage } from './BuildSettingsPage';

function render(overrides: Partial<BuildResourceState> = {}) {
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => key === LOCALE_STORAGE_KEY ? 'de' : null }, navigator: { language: 'de', languages: ['de'] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const state: BuildResourceState = { memoryLimit: null, effectiveMemory: '6g', maximumMemory: '6g', appliedMemory: '6g',
    availableOptions: ['1g', '2g', '3g', '4g', '5g', '6g'], pending: false, workerOnline: true, busy: false, ...overrides };
  client.setQueryData(['build-resources'], state);
  try {
    return renderToStaticMarkup(<QueryClientProvider client={client}><I18nProvider><MemoryRouter initialEntries={['/settings/builds']}><BuildSettingsPage /></MemoryRouter></I18nProvider></QueryClientProvider>);
  } finally { client.clear(); }
}

afterEach(() => vi.unstubAllGlobals());

describe('build memory controls', () => {
  it('offers 6 GB when permitted and keeps application memory separate', () => {
    const html = render({ memoryLimit: '6g' });
    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-valuetext="6 GB"');
    expect(html).toContain('Wie viel Speicher eine laufende App nutzen darf, stellst du im jeweiligen Projekt ein.');
    expect(html).toContain('Angewendet');
    expect(html).toContain('Speicherlimit speichern');
    const bounded = render({ maximumMemory: '2g', effectiveMemory: '2g', appliedMemory: '2g', availableOptions: ['1g', '2g'] });
    expect(bounded).not.toContain('aria-valuetext="6 GB"');
    expect(bounded).toContain('Server-Limit: 2 GB');
    expect(bounded).toContain('aria-checked="true"');
  });

  it.each([{ busy: true }, { workerOnline: false }])('disables editing when the worker cannot apply a change: %j', (state) => {
    const html = render(state);
    const control = html.match(/<button[^>]*role="switch"[^>]*>/)?.[0];
    expect(control).toContain('disabled=""');
  });

  it('shows saved memory as pending until the worker has applied it', () => {
    const html = render({ memoryLimit: '6g', appliedMemory: '2g', pending: true });
    expect(html).toContain('Wird angewendet');
    expect(html).not.toContain('>Angewendet<');
    expect(html).toContain('2 GB');
  });
});
