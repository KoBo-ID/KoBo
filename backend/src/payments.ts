import { addMonths, todayWIB } from '@kobo/shared/domain'

import type { Prisma } from './generated/prisma/client.ts'
import { enqueueEmail } from './outbox.ts'

type Tx = Prisma.TransactionClient

export async function settleInvoice(tx: Tx, invoiceId: string, paymentId: string): Promise<void> {
  const invoice = await tx.invoice.update({
    where: { id: invoiceId },
    data: { status: 'PAID' },
    include: {
      tenancy: {
        include: {
          room: {
            include: {
              kos: {
                select: {
                  name: true,
                  owner: { select: { user: { select: { name: true, email: true } } } },
                },
              },
            },
          },
          user: { select: { name: true, email: true } },
          invoices: { select: { id: true } },
        },
      },
    },
  })
  await tx.payment.updateMany({
    where: {
      invoiceId,
      id: { not: paymentId },
      provider: { in: ['MOCK', 'XENDIT'] },
      status: { in: ['CREATING', 'PENDING'] },
    },
    data: { status: 'FAILED', failureCode: 'SUPERSEDED' },
  })

  const { tenancy } = invoice
  if (tenancy.status !== 'PENDING' || tenancy.invoices.length !== 1) {
    return
  }

  await tx.tenancy.update({
    where: { id: tenancy.id },
    data: { status: 'ACTIVE', expiresAt: null },
  })
  await tx.room.update({
    where: { id: tenancy.roomId },
    data: { occupancy: 'OCCUPIED' },
  })

  const firstPeriodDate = todayWIB(tenancy.startDate)
  const monthlyRent = tenancy.agreedMonthlyRent ?? tenancy.room.priceMonthly
  const futureInvoices = Array.from({ length: tenancy.durationMonths - 1 }, (_, monthOffset) => {
    const dueDate = new Date(`${addMonths(firstPeriodDate, monthOffset + 1)}T00:00:00Z`)
    return {
      tenancyId: tenancy.id,
      periodStart: dueDate,
      dueDate,
      amount: monthlyRent,
      rentAmount: monthlyRent,
      discountAmount: 0,
      applicationFeeAmount: 0,
      ownerReceivableAmount: monthlyRent,
      gatewayFeeBearer: 'PLATFORM' as const,
    }
  })
  if (futureInvoices.length > 0) {
    await tx.invoice.createMany({ data: futureInvoices })
  }

  const { receiptNo, provider } = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { receiptNo: true, provider: true },
  })
  const appOrigin = (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')
  const receiptUrl = `${appOrigin}/kuitansi/${receiptNo}`
  const owner = tenancy.room.kos.owner.user

  await enqueueEmail(tx, {
    to: tenancy.user.email,
    template: 'payment-received',
    payload: { name: tenancy.user.name, url: receiptUrl },
  })
  await enqueueEmail(tx, {
    to: owner.email,
    template: 'payment-received-owner',
    payload: {
      name: owner.name,
      url: receiptUrl,
      tenantName: tenancy.user.name,
      kosName: tenancy.room.kos.name,
      roomNumber: tenancy.room.roomNumber,
      amount: invoice.amount,
      provider,
    },
  })
}
