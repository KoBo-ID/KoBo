import { addDays, addMonths, formatReceiptNo } from '@kobo/shared/domain'
import { kuitansiGetInput } from '@kobo/shared/schemas'
import { TRPCError } from '@trpc/server'
import { authedProcedure, router } from './trpc.ts'

export interface KuitansiView {
  receiptNumber: number
  receiptNo: string
  paidAt: string
  amount: number
  status: 'PAID' | 'REFUNDED'
  breakdown: { rent: number; applicationFee: number; discount: number; total: number }
  reference: string | null
  method: 'MOCK' | 'MANUAL' | 'XENDIT'
  manual: { method: 'CASH' | 'BANK_TRANSFER'; reference: string | null } | null
  payer: { name: string; campus: string | null }
  kos: { id: string; name: string; address: string; city: string }
  room: { roomNumber: string; floor: number; type: string }
  period: { periodStart: string; periodEnd: string; dueDate: string }
  owner: { name: string }
  viewerRole: 'TENANT' | 'OWNER'
}

const PAID_STATES = ['PAID', 'REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED']
const UNFULFILLED_REFUND = new Set(['HOLD_EXPIRED', 'TENANCY_ENDED', 'INVOICE_ALREADY_PAID', 'INVOICE_WAIVED'])

const dateOnly = (d: Date) => d.toISOString().slice(0, 10)

export const kuitansiRouter = router({
  get: authedProcedure.input(kuitansiGetInput).query(async ({ ctx, input }): Promise<KuitansiView> => {
    const p = await ctx.prisma.payment.findUnique({
      where: { receiptNo: input.receiptNo },
      include: {
        refund: { select: { reason: true } },
        invoice: {
          include: {
            tenancy: {
              include: {
                user: { select: { id: true, name: true, campus: true } },
                room: { include: { kos: { include: { owner: { include: { user: { select: { id: true, name: true } } } } } } } },
              },
            },
          },
        },
      },
    })
    if (
      !p ||
      !PAID_STATES.includes(p.status) ||
      !p.paidAt ||
      p.invoice.status !== 'PAID' ||
      (p.status !== 'PAID' && !!p.refund && UNFULFILLED_REFUND.has(p.refund.reason))
    ) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Kuitansi tidak ditemukan.' })
    }
    const { tenancy } = p.invoice
    const { kos } = tenancy.room
    if (tenancy.user.id !== ctx.user.id && kos.owner.user.id !== ctx.user.id) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Kuitansi tidak ditemukan.' })
    }
    const periodStart = dateOnly(p.invoice.periodStart)
    return {
      receiptNumber: p.receiptNo,
      receiptNo: formatReceiptNo(p.receiptNo, p.paidAt),
      paidAt: p.paidAt.toISOString(),
      amount: p.amount,
      status: p.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
      breakdown: { rent: p.invoice.rentAmount, applicationFee: p.invoice.applicationFeeAmount, discount: p.invoice.discountAmount, total: p.amount },
      reference: p.provider === 'XENDIT' ? (p.providerPaymentId ?? p.providerPaymentRequestId ?? p.externalId) : p.provider === 'MOCK' ? p.externalId : null,
      method: p.provider,
      manual: p.provider === 'MANUAL' && p.manualMethod ? { method: p.manualMethod, reference: p.manualReference } : null,
      payer: { name: tenancy.user.name, campus: tenancy.user.campus },
      kos: { id: kos.id, name: kos.name, address: kos.address, city: kos.city },
      room: { roomNumber: tenancy.room.roomNumber, floor: tenancy.room.floor, type: tenancy.room.type },
      period: { periodStart, periodEnd: addDays(addMonths(periodStart, 1), -1), dueDate: dateOnly(p.invoice.dueDate) },
      owner: { name: kos.owner.user.name },
      viewerRole: tenancy.user.id === ctx.user.id ? 'TENANT' : 'OWNER',
    }
  }),
})
