import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { BRAND_CLAIM, BRAND_NAME, useBranding } from '@/lib/brand';
import { ShelterIcon } from './ShelterIcon';
import { useI18n } from '@/i18n';

interface BrandProps {
  compact?: boolean;
  inverse?: boolean;
  linkTo?: string;
  showClaim?: boolean;
}

export function Brand({ compact = false, inverse = false, linkTo = '/', showClaim = false }: BrandProps) {
  const { t } = useI18n();
  const { profile } = useBranding();
  const light = profile.logoLight ?? profile.icon ?? profile.logoDark;
  const dark = profile.logoDark ?? light;
  const wordmark = profile.logoLayout === 'wordmark' && Boolean(light) && !compact;
  return (
    <Link
      className={cn(
        'group inline-flex min-w-0 w-fit max-w-full items-center gap-2.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        inverse ? 'text-sidebar-foreground' : 'text-foreground',
      )}
      to={linkTo}
      aria-label={showClaim && !wordmark && !compact ? undefined : t('Shelter home', 'Shelter Startseite')}
    >
      <span
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-lg',
          compact && 'size-7',
          wordmark && 'w-32 max-w-full',
        )}
        aria-hidden="true"
      >
        {light ? <>
          <img src={light} alt="" className="size-full object-contain dark:hidden" />
          <img src={dark ?? light} alt="" className="hidden size-full object-contain dark:block" />
        </> : <ShelterIcon className="size-full" />}
      </span>
      {!compact && !wordmark && (
        <span className="grid min-w-0 gap-0.5 leading-none">
          <span className="truncate text-[1.45rem] font-bold tracking-[-0.05em]">{BRAND_NAME}</span>
          {showClaim && BRAND_CLAIM && <span className="break-words text-[0.65rem] font-medium tracking-[0.06em] text-muted-foreground">{BRAND_CLAIM}</span>}
        </span>
      )}
    </Link>
  );
}
