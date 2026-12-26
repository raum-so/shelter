import { useLayoutEffect, useRef, useState } from 'react';
import { Check, List } from 'lucide-react';
import { useI18n } from '@/i18n';
import { TabsList, TabsTrigger } from './ui/tabs';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';

type Section<T extends string> = { id: T; label: string; count?: number };

export function SectionTabs<T extends string>({ label, items, selected, onSelect }: {
  label: string;
  items: readonly Section<T>[];
  selected: string;
  onSelect: (id: T) => void;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const box = host.current;
    const strip = list.current;
    if (!box || !strip) return;
    // Measure against the full row. Hiding the shortcut must free its space again.
    const measure = () => setOverflow(strip.scrollWidth > box.clientWidth + 1);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    for (const tab of strip.children) observer?.observe(tab);
    measure();
    return () => observer?.disconnect();
  }, [items]);
  const all = t('All sections', 'Alle Bereiche');
  return (
    <div ref={host} className="flex min-w-0 items-center gap-1 border-b">
      <TabsList ref={list} variant="line" aria-label={label} className="min-w-0 flex-1 border-0">
        {items.map(item => (
          <TabsTrigger key={item.id} value={item.id}>
            {item.label}
            {!!item.count && <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-[0.65rem]">{item.count}</Badge>}
          </TabsTrigger>
        ))}
      </TabsList>
      {overflow && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon" variant="ghost" title={all} aria-label={all}>
              <List aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {items.map(item => (
              <DropdownMenuItem key={item.id} onSelect={() => onSelect(item.id)} aria-current={item.id === selected ? 'page' : undefined}>
                {item.label}
                {item.id === selected && <Check className="ml-auto" aria-hidden="true" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
