import { expect, it } from 'vitest';
import { loginDestination } from './login-destination';

it('preserves the intended local destination across a login or MFA challenge', () => {
  const from = '/settings/api?agent=pair';
  expect(loginDestination({ from })).toBe(from);
  expect(loginDestination({ from: '/projects/one#settings' })).toBe('/projects/one#settings');
});

it('rejects external destinations and sign-in loops', () => {
  for (const from of [null, 1, 'https://example.org', '//example.org', '/\\example.org', '/a/..//other', '/login?agent=pair', '/LOGIN/']) {
    expect(loginDestination({ from })).toBe('/');
  }
});
