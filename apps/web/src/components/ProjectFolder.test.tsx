// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import { I18nProvider } from '@/i18n';
import type { Project } from '@/types';
import { ProjectFolder } from './ProjectFolder';

function site(id: string): Project {
  return {
    id: 'portfolio',
    name: 'Portfolio',
    status: 'live',
    activeDeploymentId: id,
    preview: {
      status: 'ready',
      deploymentId: id,
      imageUrl: '/api/projects/portfolio/preview?deployment=' + id,
    },
  };
}

function show(project: Project) {
  const client = new QueryClient();
  return render(<ProjectFolder project={project} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <I18nProvider>{children}</I18nProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
}

afterEach(cleanup);

it('keeps the folder usable when a preview fails and tries the next active version', () => {
  const { container, rerender } = show(site('first'));
  const picture = container.querySelector('img')!;
  expect(picture.getAttribute('src')).toBe(site('first').preview?.imageUrl);
  fireEvent.error(picture);
  expect(container.querySelector('img')).toBeNull();
  expect(screen.getByRole('link').getAttribute('href')).toBe('/projects/portfolio');
  rerender(<ProjectFolder project={site('first')} />);
  expect(container.querySelector('img')).toBeNull();
  rerender(<ProjectFolder project={site('next')} />);
  expect(container.querySelector('img')?.getAttribute('src')).toBe(site('next').preview?.imageUrl);
});

it('does not request a stale image or show a pending screenshot for file storage', () => {
  const first = site('first');
  const { container, rerender } = show({ ...first, activeDeploymentId: 'other' });
  expect(container.querySelector('img')).toBeNull();
  const waiting: Project = { ...first, preview: { status: 'pending', deploymentId: 'first' } };
  rerender(<ProjectFolder project={waiting} />);
  expect(screen.getByText('Creating preview')).toBeTruthy();
  const currentDeployment = { id: 'first', status: 'ready', runtimeKind: 'files' } as const;
  rerender(<ProjectFolder project={{ ...waiting, currentDeployment }} />);
  expect(screen.queryByText('Creating preview')).toBeNull();
  expect(screen.getByText('File storage')).toBeTruthy();
  rerender(<ProjectFolder project={{ ...first, currentDeployment }} />);
  expect(container.querySelector('img')).toBeNull();
});
