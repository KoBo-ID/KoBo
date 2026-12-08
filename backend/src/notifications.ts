import { diffDays, todayWIB } from '@kobo/shared/domain'

import type { PrismaClient } from './db/client.ts'
import { enqueueEmail } from './outbox.ts'
import { startPeriodic, type StopWorker } from './worker.ts'

export type ReminderKind = 'REMINDER_H7' | 'REMINDER_H3' | 'REMINDER_H1' | 'EMERGENCY_CONTACT'
export type NotificationKind = ReminderKind | 'hold-expiring'

export const EMERGENCY_AFTER_DAYS = 7
export const HOLD_EXPIRING_WINDOW_HOURS = 6

const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 86_400_000
const LOOKBACK_DAYS = 60
const LOOKAHEAD_DAYS = 7
const MAX_SCAN_BATCH = 500
const MAX_FAILURE_REASON_LENGTH = 200
const DEFAULT_INTERVAL_MS = 10 * 60_000

export interface WhatsAppMessage {
  to: string
  text: string
  kind: ReminderKind
}

export interface WhatsAppProvider {
  send(message: WhatsAppMessage): Promise<void>
}

export class ConsoleWhatsApp implements WhatsAppProvider {
  async send(message: WhatsAppMessage): Promise<void> {
    const maskedPhone = `${message.to.slice(0, 4)}****`
    const preview = message.text.slice(0, 60)
    console.log(`[whatsapp:console] ${message.kind} -> ${maskedPhone}: ${preview}...`)
  }
}

export class FakeWhatsApp implements WhatsAppProvider {
  readonly sent: WhatsAppMessage[] = []
  failWith: Error | null = null

  async send(message: WhatsAppMessage): Promise<void> {
    if (this.failWith) {
      throw this.failWith
    }
    this.sent.push(message)
  }
}

export function whatsappFromEnv(): WhatsAppProvider {
  return new ConsoleWhatsApp()
}

export function reminderKind(daysToDue: number): ReminderKind | null {
  if (daysToDue < 0 || daysToDue > 7) {
    return null
  }
  if (daysToDue <= 1) {
    return 'REMINDER_H1'
  }
  if (daysToDue <= 3) {
    return 'REMINDER_H3'
  }
  return 'REMINDER_H7'
}

const formatRupiah = (amount: number) => `Rp ${amount.toLocaleString('id-ID')}`

function dayLabel(days: number): string {
  if (days <= 0) {
    return 'hari ini'
  }
  if (days === 1) {
    return 'besok'
  }
  return `${days} hari lagi`
}

export function tenantReminderText(params: {
  name: string
  kosName: string
  roomNumber: string
  amount: number
  days: number
  url: string
}): string {
  return (
    `Halo ${params.name}, tagihan sewa ${formatRupiah(params.amount)} untuk kamar ` +
    `${params.roomNumber} di ${params.kosName} jatuh tempo ${dayLabel(params.days)}. ` +
    `Bayar lewat KoBo: ${params.url} . Abaikan pesan ini jika sudah membayar. ` +
    'Matikan pengingat di halaman Profil.'
  )
}

export function emergencyContactText(params: {
  studentName: string
  contactName: string
}): string {
  return (
    `Halo ${params.contactName}, ini KoBo. ${params.studentName} mencantumkan Anda sebagai ` +
    `kontak darurat. Pembayaran sewa kos ${params.studentName} belum kami terima lebih dari ` +
    'seminggu. Mohon sampaikan agar segera menghubungi pemilik kos. ' +
    'Balas BERHENTI jika Anda tidak ingin dihubungi lagi.'
  )
}

export interface ScanResult {
  scanned: number
  sent: number
  failed: number
}

interface NotificationDeps {
  whatsapp: WhatsAppProvider
}

async function claim(
  prisma: PrismaClient,
  row: {
    invoiceId: string
    kind: NotificationKind
    channel: 'EMAIL' | 'WHATSAPP'
    recipient: 'PENYEWA' | 'KONTAK_DARURAT'
  },
): Promise<string | null> {
  const created = await prisma.notificationLog.createManyAndReturn({
    data: [{ ...row, status: 'SENT' }],
    skipDuplicates: true,
    select: { id: true },
  })
  return created[0]?.id ?? null
}

async function scanInvoiceReminders(
  prisma: PrismaClient,
  today: string,
  origin: string,
  deps: NotificationDeps,
  result: ScanResult,
): Promise<void> {
  const from = new Date(`${today}T00:00:00Z`)
  const windowStart = new Date(from.getTime() - LOOKBACK_DAYS * MS_PER_DAY)
  const windowEnd = new Date(from.getTime() + LOOKAHEAD_DAYS * MS_PER_DAY)
  const invoices = await prisma.invoice.findMany({
    where: {
      status: 'UNPAID',
      dueDate: { gte: windowStart, lte: windowEnd },
      tenancy: { status: 'ACTIVE' },
    },
    include: {
      tenancy: {
        include: {
          user: true,
          room: {
            include: {
              kos: { include: { owner: { include: { user: { select: { isDemo: true } } } } } },
            },
          },
        },
      },
    },
    orderBy: { dueDate: 'asc' },
    take: MAX_SCAN_BATCH,
  })

  for (const invoice of invoices) {
    const tenancy = invoice.tenancy
    const user = tenancy.user
    if (user.isDemo || tenancy.room.kos.owner.user.isDemo) {
      continue
    }

    result.scanned += 1
    const due = invoice.dueDate.toISOString().slice(0, 10)
    const daysToDue = diffDays(today, due)
    const kind = reminderKind(daysToDue)

    if (kind && !user.notifyOptOut) {
      const base = {
        name: user.name,
        kosName: tenancy.room.kos.name,
        roomNumber: tenancy.room.roomNumber,
        amount: invoice.amount,
        days: daysToDue,
        url: `${origin}/my-kos`,
      }
      const emailClaimId = await claim(prisma, {
        invoiceId: invoice.id,
        kind,
        channel: 'EMAIL',
        recipient: 'PENYEWA',
      })
      if (emailClaimId) {
        await enqueueEmail(prisma, {
          to: user.email,
          template: 'invoice-reminder',
          payload: { ...base, dueDate: due },
        })
        result.sent += 1
      }
      if (user.phone) {
        const logId = await claim(prisma, {
          invoiceId: invoice.id,
          kind,
          channel: 'WHATSAPP',
          recipient: 'PENYEWA',
        })
        if (logId) {
          await deliver(
            prisma,
            deps.whatsapp,
            logId,
            { to: user.phone, text: tenantReminderText(base), kind },
            result,
          )
        }
      }
    }

    const shouldNotifyEmergency =
      -daysToDue >= EMERGENCY_AFTER_DAYS &&
      user.emergencyContactPhone &&
      user.emergencyContactConsentAt
    if (shouldNotifyEmergency && user.emergencyContactPhone) {
      const logId = await claim(prisma, {
        invoiceId: invoice.id,
        kind: 'EMERGENCY_CONTACT',
        channel: 'WHATSAPP',
        recipient: 'KONTAK_DARURAT',
      })
      if (logId) {
        const text = emergencyContactText({
          studentName: user.name,
          contactName: user.emergencyContactName ?? 'Bapak/Ibu',
        })
        await deliver(
          prisma,
          deps.whatsapp,
          logId,
          { to: user.emergencyContactPhone, text, kind: 'EMERGENCY_CONTACT' },
          result,
        )
      }
    }
  }
}

async function scanExpiringHolds(
  prisma: PrismaClient,
  now: Date,
  origin: string,
  result: ScanResult,
): Promise<void> {
  const holdCutoff = new Date(now.getTime() + HOLD_EXPIRING_WINDOW_HOURS * MS_PER_HOUR)
  const expiringHolds = await prisma.tenancy.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { gt: now, lte: holdCutoff },
    },
    include: {
      user: { select: { name: true, email: true, isDemo: true } },
      room: {
        include: {
          kos: { include: { owner: { include: { user: { select: { isDemo: true } } } } } },
        },
      },
      invoices: {
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        take: 1,
        select: { id: true, status: true, amount: true },
      },
    },
    orderBy: { expiresAt: 'asc' },
    take: MAX_SCAN_BATCH,
  })

  for (const tenancy of expiringHolds) {
    if (!tenancy.expiresAt) {
      continue
    }
    const invoice = tenancy.invoices[0]
    if (!invoice || invoice.status !== 'UNPAID') {
      continue
    }
    if (tenancy.user.isDemo || tenancy.room.kos.owner.user.isDemo) {
      continue
    }

    result.scanned += 1
    const claimId = await claim(prisma, {
      invoiceId: invoice.id,
      kind: 'hold-expiring',
      channel: 'EMAIL',
      recipient: 'PENYEWA',
    })
    if (claimId) {
      await enqueueEmail(prisma, {
        to: tenancy.user.email,
        template: 'hold-expiring',
        payload: {
          studentName: tenancy.user.name,
          kosName: tenancy.room.kos.name,
          roomNumber: tenancy.room.roomNumber,
          amount: invoice.amount,
          holdExpiresAt: tenancy.expiresAt.toISOString(),
          myKosUrl: `${origin}/my-kos`,
        },
      })
      result.sent += 1
    }
  }
}

export async function scanNotifications(
  prisma: PrismaClient,
  now: Date,
  deps: NotificationDeps,
): Promise<ScanResult> {
  const result: ScanResult = { scanned: 0, sent: 0, failed: 0 }
  const today = todayWIB(now)
  const origin = (process.env.BETTER_AUTH_URL ?? '').replace(/\/+$/, '')

  await scanInvoiceReminders(prisma, today, origin, deps, result)
  await scanExpiringHolds(prisma, now, origin, result)

  return result
}

async function deliver(
  prisma: PrismaClient,
  provider: WhatsAppProvider,
  logId: string,
  message: WhatsAppMessage,
  result: ScanResult,
): Promise<void> {
  try {
    await provider.send(message)
    result.sent += 1
  } catch (error) {
    result.failed += 1
    const reason = (error instanceof Error ? error.message : 'gagal').slice(
      0,
      MAX_FAILURE_REASON_LENGTH,
    )
    await prisma.notificationLog.update({
      where: { id: logId },
      data: { status: 'FAILED', reason },
    })
  }
}

export function startNotificationWorker(
  prisma: PrismaClient,
  deps: NotificationDeps,
  intervalMs = DEFAULT_INTERVAL_MS,
): StopWorker {
  return startPeriodic('notifications', intervalMs, () =>
    scanNotifications(prisma, new Date(), deps),
  )
}
