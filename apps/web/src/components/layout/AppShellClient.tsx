'use client';

import nextDynamic from 'next/dynamic';
import type { ReactNode } from 'react';

const AppShellDynamic = nextDynamic(
  () => import('@/components/layout/AppShell').then((m) => m.AppShell),
  { ssr: false }
);

export function AppShellClient({ children, demoMode }: { children: ReactNode; demoMode?: boolean }) {
  return <AppShellDynamic demoMode={demoMode}>{children}</AppShellDynamic>;
}