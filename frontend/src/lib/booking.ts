import { useQuery } from '@tanstack/react-query';
import { useSession } from './session';
import { useTRPC } from './trpc';

export function useLiveTenancyCount(): number {
  const trpc = useTRPC();
  const { me } = useSession();
  const q = useQuery({ ...trpc.booking.mine.queryOptions(), enabled: !!me });
  if (!me) return 0;
  return (q.data ?? []).filter((t) => t.derivedStatus !== 'vacant').length;
}
