import { Aperture, Feather, Flower2, Gem, Mountain, Orbit, Origami, Shell, Sprout, Sun } from 'lucide-react';
import { cn } from '@/lib/utils';

const symbols = [Mountain, Feather, Orbit, Shell, Origami, Flower2, Gem, Aperture, Sun, Sprout];
const colors = ['sky', 'peach', 'sand', 'sage', 'rose', 'iris'];

// A rename or a new deployment must not change a project's visual identity.
export function projectIdentity(id: string) {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return { color: colors[(hash >>> 21) % colors.length]!, Symbol: symbols[(hash >>> 8) % symbols.length]! };
}

export function ProjectMark({ id, className }: { id: string; className?: string }) {
  const { color, Symbol } = projectIdentity(id);
  return (
    <span aria-hidden="true" data-project-color={color}
      className={cn('project-mark grid size-10 shrink-0 place-items-center rounded-xl', className)}>
      <Symbol strokeWidth={1.85} className="size-[57%]" />
    </span>
  );
}
