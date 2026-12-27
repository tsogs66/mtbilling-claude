import { TabPills } from './ui';
import type { OpticalRxFilter } from '../lib/opticalHealth';

const RX_FILTER_TABS: { key: OpticalRxFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'weak', label: 'Weak & Critical' },
  { key: 'critical', label: 'Critical' },
  { key: 'unknown', label: 'Unknown' },
];

export default function OpticalRxFilterBar({
  value,
  onChange,
  className = '',
}: {
  value: OpticalRxFilter;
  onChange: (next: OpticalRxFilter) => void;
  className?: string;
}) {
  return (
    <TabPills
      tabs={RX_FILTER_TABS}
      active={value}
      onChange={onChange}
      className={className}
    />
  );
}
