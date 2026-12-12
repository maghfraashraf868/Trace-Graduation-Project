export const dynamic = 'force-dynamic';
import { AppShellClient } from '@/components/layout/AppShellClient';
import { demoModeReport } from '@/lib/demoMode';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <AppShellClient demoMode={demoModeReport().enabled}>{children}</AppShellClient>;
}