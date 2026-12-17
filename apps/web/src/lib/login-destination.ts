// The session query and the login form can both finish first. Preserve the
// same local destination (including a pairing request) in either order.
export function loginDestination(state: unknown): string {
  const from = state && typeof state === 'object' && 'from' in state ? state.from : undefined;
  if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//') || /[\\\p{C}]/u.test(from)) return '/';
  try {
    const url = new URL(from, 'https://panel.invalid');
    if (url.origin !== 'https://panel.invalid' || url.pathname.startsWith('//') || /^\/login\/?$/i.test(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
