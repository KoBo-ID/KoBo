export function isAutoApproved(email: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const rules = (env.OWNER_AUTO_APPROVE ?? '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean)
  const mail = email.trim().toLowerCase()
  return rules.some((r) => (r.startsWith('@') ? mail.endsWith(r) : mail === r))
}
