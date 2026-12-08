import '../src/env.ts'
import { createPrisma } from '../src/db/client.ts'
import { requireEnv } from '../src/env.ts'

const [first, second] = process.argv.slice(2)
const prisma = createPrisma(requireEnv('DATABASE_URL'))

async function listPending() {
  const rows = await prisma.ownerProfile.findMany({
    where: { verificationStatus: { not: 'DISETUJUI' } },
    orderBy: { memberSince: 'asc' },
    select: {
      memberSince: true,
      ownershipType: true,
      verificationStatus: true,
      user: { select: { email: true, name: true, phone: true } },
      _count: { select: { kos: true } },
    },
  })
  const table = rows.map((row) => ({
    since: row.memberSince.toISOString().slice(0, 10),
    email: row.user.email,
    name: row.user.name,
    phone: row.user.phone,
    ownershipType: row.ownershipType,
    status: row.verificationStatus,
    kos: row._count.kos,
  }))
  console.table(table)
}

async function revokeOwner(rawEmail: string) {
  const email = rawEmail.toLowerCase()
  const revoked = await prisma.$transaction(async (tx) => {
    const profile = await tx.ownerProfile.findFirst({
      where: { user: { email } },
      select: { id: true, userId: true },
    })
    if (!profile) {
      return false
    }

    const now = new Date()
    await tx.ownerDocument.updateMany({
      where: { userId: profile.userId, status: 'APPROVED' },
      data: {
        status: 'REJECTED',
        reason: 'Persetujuan dicabut — unggah ulang dokumen',
        decidedAt: now,
      },
    })
    await tx.ownerProfile.update({
      where: { id: profile.id },
      data: {
        approvedAt: null,
        verificationStatus: 'BELUM_KIRIM',
        verificationReason: null,
        verificationAttempts: 0,
      },
    })
    return true
  })
  console.log(revoked ? `Hidden: ${rawEmail}` : `No owner with email ${rawEmail}`)
}

async function approveOwner(rawEmail: string) {
  const email = rawEmail.toLowerCase()
  const result = await prisma.ownerProfile.updateMany({
    where: { user: { email }, verificationStatus: { not: 'DISETUJUI' } },
    data: { verificationStatus: 'DISETUJUI', verificationReason: null, approvedAt: new Date() },
  })
  const message = result.count
    ? `Approved: ${rawEmail}`
    : `Nothing to approve for ${rawEmail} (unknown email, or already approved)`
  console.log(message)
}

try {
  if (first === 'list') {
    await listPending()
  } else if (first === 'revoke' && second) {
    await revokeOwner(second)
  } else if (first && first.includes('@')) {
    await approveOwner(first)
  } else {
    console.error('Usage: list | <email> | revoke <email>')
    process.exitCode = 2
  }
} finally {
  await prisma.$disconnect()
}
