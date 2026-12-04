import { addMonths, todayWIB } from '@kobo/shared/domain'
import { enqueueEmail } from './outbox.ts'
import type { Prisma } from './generated/prisma/client.ts'

type Tx = Prisma.TransactionClient

export async function settleInvoice(tx: Tx, invoiceId: string, paymentId: string): Promise<void> {
  const invoice = await tx.invoice.update({
    where: { id: invoiceId },
    data: { status: 'PAID' },
    include: {
      tenancy: {
        include: {
          room: { include: { kos: { select: { name: true, owner: { select: { user: { select: { name: true, email: true } } } } } } } },
          user: { select: { name: true, email: true } },
          invoices: { select: { id: true } },
        },
      },
    },
  })
  await tx.payment.updateMany({
    where: { invoiceId, id: { not: paymentId }, provider: { in: ['MOCK', 'XENDIT'] }, status: { in: ['CREATING', 'PENDING'] } },
    data: { status: 'FAILED', failureCode: 'SUPERSEDED' },
  })
  const { tenancy } = invoice
  if (tenancy.status !== 'PENDING' || tenancy.invoices.length !== 1) return

  await tx.tenancy.update({ where: { id: tenancy.id }, data: { status: 'ACTIVE', expiresAt: null } })
  await tx.room.update({ where: { id: tenancy.roomId }, data: { occupancy: 'OCCUPIED' } })
  const first = todayWIB(tenancy.startDate)
  const rent = tenancy.agreedMonthlyRent ?? tenancy.room.priceMonthly
  const later = Array.from({ length: tenancy.durationMonths - 1 }, (_, i) => {
    const due = new Date(`${addMonths(first, i + 1)}T00:00:00Z`)
    return {
      tenancyId: tenancy.id,
      periodStart: due,
      dueDate: due,
      amount: rent,
      rentAmount: rent,
      discountAmount: 0,
      applicationFeeAmount: 0,
      ownerReceivableAmount: rent,
      gatewayFeeBearer: 'PLATFORM' as const,
    }
  })
  if (later.length) await tx.invoice.createMany({ data: later })

  const { receiptNo, provider } = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { receiptNo: true, provider: true } })
  const origin = (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')
  await enqueueEmail(tx, {
    to: tenancy.user.email,
    template: 'payment-received',
    payload: { name: tenancy.user.name, url: `${origin}/kuitansi/${receiptNo}` },
  })
  const owner = tenancy.room.kos.owner.user
  await enqueueEmail(tx, {
    to: owner.email,
    template: 'payment-received-owner',
    payload: { name: owner.name, url: `${origin}/kuitansi/${receiptNo}`, tenantName: tenancy.user.name, kosName: tenancy.room.kos.name, roomNumber: tenancy.room.roomNumber, amount: invoice.amount, provider },
  })
}
