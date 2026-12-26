import type { ReactNode } from 'react';
import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { Card, CardContent } from '@/components/ui/card';

export function ServiceIntro({ service, title, description, children }: {
  service: 'database' | 'model';
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card className="service-intro" data-service={service}>
      <CardContent className="flex h-full flex-wrap items-center justify-between gap-5">
        <div className="service-intro-body flex min-w-0 flex-1 items-start gap-4">
          <WorkspaceIcon name={service} className="size-11 sm:size-14" />
          <div className="grid gap-1.5">
            <h2 className="section-name">{title}</h2>
            <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p>
          </div>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
