import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Preference {
  expert: boolean;
  temporary: boolean;
  setExpert: (value: boolean) => void;
}

const ExpertMode = createContext<Preference>({ expert: false, temporary: false, setExpert: () => {} });

export function useExpertMode() {
  return useContext(ExpertMode);
}

// This is a display preference. Never use it to grant permissions or skip reviews.
export function ExpertModeProvider({ userId, children }: { userId?: string; children: ReactNode }) {
  const storageKey = userId ? `shelter.expert.${userId}` : null;
  const [preference, setPreference] = useState(() => {
    try {
      if (storageKey) return { expert: window.localStorage.getItem(storageKey) === '1', temporary: false };
    } catch { /* Storage can be blocked in a private window. */ }
    return { expert: false, temporary: true };
  });

  useEffect(() => {
    if (!storageKey) return;
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) {
        setPreference({ expert: event.key !== null && event.newValue === '1', temporary: false });
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);

  function setExpert(expert: boolean) {
    try {
      if (storageKey) {
        window.localStorage.setItem(storageKey, expert ? '1' : '0');
        setPreference({ expert, temporary: false });
        return;
      }
    } catch { /* Keep the choice for this session. */ }
    setPreference({ expert, temporary: true });
  }

  return <ExpertMode.Provider value={{ ...preference, setExpert }}>{children}</ExpertMode.Provider>;
}

// Keep content mounted so a manual disclosure never resets a draft.
export function TechnicalDetails({ title, children, className, lazy = false }: {
  title: string; children: ReactNode; className?: string; lazy?: boolean;
}) {
  const { expert } = useExpertMode();
  const [visited, setVisited] = useState(false);
  return (
    <details open={expert} className={cn('group/technical min-w-0', className)}
      onToggle={event => { if (lazy && event.currentTarget.open) setVisited(true); }}>
      <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium text-muted-foreground outline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 -rotate-90 group-open/technical:rotate-0" />
        {title}
      </summary>
      {(!lazy || visited || expert) && <div className="mt-2 grid min-w-0 gap-5">{children}</div>}
    </details>
  );
}
