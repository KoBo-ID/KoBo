export function isAutoApproved(email: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const rawRules = (env.OWNER_AUTO_APPROVE ?? '').split(',')
  const trimmedRules = rawRules.map((rule) => rule.trim().toLowerCase())
  const rules = trimmedRules.filter(Boolean)
  const normalizedEmail = email.trim().toLowerCase()

  return rules.some((rule) => {
    return rule.startsWith('@') ? normalizedEmail.endsWith(rule) : normalizedEmail === rule
  })
}
