import { useQuery } from '@tanstack/react-query';

import { useTRPC } from './trpc';

export function useOwnerBadges(kosId: string | undefined): { dashboard: number; reviews: number } {
  const trpc = useTRPC();
  const enabled = !!kosId;
  const id = kosId ?? '';
  const board = useQuery({ ...trpc.owner.board.queryOptions({ kosId: id }), enabled });
  const applications = useQuery({
    ...trpc.application.ownerList.queryOptions({ kosId: id }),
    enabled,
  });
  const visits = useQuery({ ...trpc.owner.visits.queryOptions({ kosId: id }), enabled });
  const reviews = useQuery({ ...trpc.owner.reviews.queryOptions({ kosId: id }), enabled });

  const rooms = board.data?.rooms ?? [];
  const late = rooms.filter((room) => room.status === 'overdue' || room.status === 'due').length;
  const needsReview = rooms.filter((room) => room.payment?.state === 'NEEDS_REVIEW').length;
  const leaseEnded = rooms.filter((room) => room.leaseEnded && room.tenancyId).length;
  const formerArrears = (board.data?.summary.formerTenantArrears ?? []).reduce(
    (sum, item) => sum + item.invoices.length,
    0,
  );
  const scheduledVisits = (visits.data ?? []).filter(
    (visit) => visit.status === 'SCHEDULED',
  ).length;
  const dashboard =
    late +
    needsReview +
    leaseEnded +
    formerArrears +
    (applications.data?.length ?? 0) +
    scheduledVisits;
  const unanswered = (reviews.data ?? []).filter((review) => !review.ownerReply).length;
  return { dashboard, reviews: unanswered };
}
