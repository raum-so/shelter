import { useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';

export function Help({ topic, text }: { topic: string; text: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          type="button"
          aria-label={t('Help with {topic}', 'Hilfe zu {topic}', { topic })}
          className="inline-flex size-7 shrink-0 cursor-help items-center justify-center rounded-full align-middle text-muted-foreground outline-offset-1 hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=instant-open]:bg-accent pointer-coarse:size-9"
          onPointerDownCapture={() => { wasOpen.current = open; }}
          onClick={event => {
            // Radix normally dismisses on press. A tap also needs to open the hint.
            event.preventDefault();
            setOpen(event.detail === 0 || !wasOpen.current);
          }}
        >
          <Info className="size-4" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent sideOffset={5} collisionPadding={14} className="max-w-[min(18rem,calc(100vw-2rem))] rounded-xl px-4 py-3 text-[13px] leading-relaxed text-pretty shadow-panel">
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// Keep the button beside the label so a tap cannot toggle its input.
export function WithHelp({ topic, text, children }: { topic: string; text?: string; children: ReactNode }) {
  if (!text) return <>{children}</>;
  return <div className="inline-flex min-w-0 items-center gap-1">{children}<Help topic={topic} text={text} /></div>;
}
