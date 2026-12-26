import { useBranding } from '@/lib/brand';
import type { ImgHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

type ShelterIconProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'alt' | 'height' | 'src' | 'width'> & {
  title?: string;
};

export function ShelterIcon({ className, title, ...props }: ShelterIconProps) {
  const { profile, revision } = useBranding();
  return (
    <img
      src={profile.icon ?? profile.logoLight ?? profile.logoDark ?? (profile.name === "Shelter" ? "/brand/shelter-icon-64.png" : `/api/branding/assets/icon?v=${revision}`)}
      width="64"
      height="64"
      alt={title ?? ''}
      className={cn('size-7 rounded-[23%] object-contain', className)}
      aria-hidden={title ? undefined : true}
      draggable={false}
      {...props}
    />
  );
}
