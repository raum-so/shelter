import { cn } from '@/lib/utils';

// A small mirrored identicon stays stable across renames and requires no external icons.
export function ProjectMark({ id, className }: { id: string; className?: string }) {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const cells = Array.from({ length: 25 }, (_, i) => {
    const x = i % 5, y = Math.floor(i / 5);
    const bit = y * 3 + Math.min(x, 4 - x);
    return hash & (1 << bit) || i === 12 ? <rect key={i} x={x * 4} y={y * 4} width="3.6" height="3.6" rx=".7" /> : null;
  });
  return (
    <span aria-hidden="true" className={cn('grid size-10 shrink-0 place-items-center rounded-xl border bg-muted/60 text-foreground/75', className)}>
      <svg viewBox="0 0 20 20" fill="currentColor" className="size-5">{cells}</svg>
    </span>
  );
}
