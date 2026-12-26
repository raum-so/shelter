import { build } from 'vite';
import { expect, it } from 'vitest';

it('keeps Monaco out of the initial panel and sign-in module graph', async () => {
  const bundle = await build({
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  });
  const chunks = (Array.isArray(bundle) ? bundle : [bundle])
    .flatMap(result => 'output' in result ? result.output : [])
    .filter(item => item.type === 'chunk');
  const entry = chunks.find(chunk => chunk.isEntry && chunk.facadeModuleId?.endsWith('/index.html'));
  const editor = chunks.filter(chunk => chunk.moduleIds.some(id => id.includes('/monaco-editor/')));
  expect(entry).toBeDefined();
  expect(editor.length).toBeGreaterThan(0);

  const initial = new Set([entry!.fileName]);
  for (const name of initial) {
    const chunk = chunks.find(candidate => candidate.fileName === name);
    for (const dependency of chunk?.imports ?? []) initial.add(dependency);
  }
  expect(editor.filter(chunk => initial.has(chunk.fileName)).map(chunk => chunk.fileName)).toEqual([]);
}, 30_000);
