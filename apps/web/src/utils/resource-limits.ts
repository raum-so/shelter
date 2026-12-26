const units: Record<string, number> = { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };

export function memoryLimitBytes(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([bkmg]?)$/i.exec(value.trim());
  if (!match) return null;
  const bytes = Number(match[1]) * (units[match[2]!.toLowerCase()] ?? 1);
  return Number.isFinite(bytes) ? bytes : null;
}

export function formatMemoryLimit(value: string, locale: string): string {
  const bytes = memoryLimitBytes(value);
  if (bytes === null) return value;
  const gigabytes = bytes >= 1024 ** 3;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(bytes / (gigabytes ? 1024 ** 3 : 1024 ** 2))} ${gigabytes ? 'GB' : 'MB'}`;
}
