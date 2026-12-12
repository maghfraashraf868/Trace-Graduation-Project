export const dynamic = 'force-dynamic';
import { QueueView } from '@/components/queue/QueueView';

export const metadata = {
  title: 'Investigation Queue',
};

export default function QueuePage() {
  return <QueueView />;
}
