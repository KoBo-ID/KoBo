export const DISCOUNT_LABEL = 'Diskon Kampus Mitra'
export const MIN_FIRST_INVOICE = 10_000
export const MAX_LEASE_MONTHS = 12

export function clampDiscount(rent: number, applicationFee: number, discount: number): number {
  const safeRent = Math.max(0, Math.trunc(rent))
  const safeFee = Math.max(0, Math.trunc(applicationFee))
  const safeDiscount = Math.max(0, Math.trunc(discount))

  const gross = safeRent + safeFee
  const maxByFloor = Math.max(0, gross - Math.min(gross, MIN_FIRST_INVOICE))

  return Math.min(safeDiscount, safeRent, maxByFloor)
}

export interface CheckoutInput {
  monthlyRent: number
  applicationFee: number
  discountAmount: number
  discountEligible: boolean
}

export interface CheckoutTotal {
  rent: number
  applicationFee: number
  discount: number
  total: number
}

export function computeCheckoutTotal(input: CheckoutInput): CheckoutTotal {
  const rent = Math.max(0, Math.trunc(input.monthlyRent))
  const applicationFee = Math.max(0, Math.trunc(input.applicationFee))
  const gross = rent + applicationFee
  const requested = input.discountEligible ? Math.max(0, Math.trunc(input.discountAmount)) : 0
  const discount = clampDiscount(rent, applicationFee, requested)

  return { rent, applicationFee, discount, total: gross - discount }
}

export interface LeaseQuoteInput extends CheckoutInput {
  months: number
}

export interface LeaseQuote {
  rent: number
  applicationFee: number
  discount: number
  firstPayment: number
  laterMonths: number
  laterTotal: number
  leaseTotal: number
}

export function leaseQuote(input: LeaseQuoteInput): LeaseQuote {
  const firstCheckout = computeCheckoutTotal(input)
  const months = Math.min(MAX_LEASE_MONTHS, Math.max(1, Math.trunc(input.months)))
  const laterMonths = months - 1
  const laterTotal = laterMonths * firstCheckout.rent

  return {
    rent: firstCheckout.rent,
    applicationFee: firstCheckout.applicationFee,
    discount: firstCheckout.discount,
    firstPayment: firstCheckout.total,
    laterMonths,
    laterTotal,
    leaseTotal: firstCheckout.total + laterTotal,
  }
}
