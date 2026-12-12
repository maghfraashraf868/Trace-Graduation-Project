export const dynamic = 'force-dynamic';
import { DetectionsView } from '@/components/detections/DetectionsView';

export const metadata = {
  title: 'Detection rules',
};

export default function DetectionPage() {
  return <DetectionsView />;
}
