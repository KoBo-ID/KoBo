import { applicationRouter } from './application.ts'
import { authRouter } from './auth.ts'
import { bookingRouter } from './booking.ts'
import { demoRouter } from './demo.ts'
import { kosRouter } from './kos.ts'
import { kuitansiRouter } from './kuitansi.ts'
import { campusRouter, catalogRouter, regionRouter } from './location.ts'
import { matchingRouter } from './matching.ts'
import { ownerRouter } from './owner.ts'
import { ownerVerificationRouter } from './ownerVerification.ts'
import { paymentRouter } from './payment.ts'
import { placeRouter } from './place.ts'
import { reviewRouter } from './review.ts'
import { studentVerificationRouter } from './studentVerification.ts'
import { router } from './trpc.ts'
import { visitRouter } from './visit.ts'
import { waitlistRouter } from './waitlist.ts'

export const appRouter = router({
  auth: authRouter,
  kos: kosRouter,
  owner: ownerRouter,
  application: applicationRouter,
  booking: bookingRouter,
  payment: paymentRouter,
  place: placeRouter,
  kuitansi: kuitansiRouter,
  review: reviewRouter,
  visit: visitRouter,
  waitlist: waitlistRouter,
  demo: demoRouter,
  region: regionRouter,
  campus: campusRouter,
  catalog: catalogRouter,
  studentVerification: studentVerificationRouter,
  ownerVerification: ownerVerificationRouter,
  matching: matchingRouter,
})

export type AppRouter = typeof appRouter
export type { Place } from '../geocode.ts'
export type { RegionView, CampusView, CatalogStatus } from './location.ts'
export type { OwnerPlaceRow } from './ownerPlaces.ts'
export type { TenantProfile, OwnerNotificationRow } from './ownerTenant.ts'
export type { NearbyView, NearbyGroup, NearbyItem } from '../placeCatalog.ts'
export type { KosCard, KosSearchCard, KosDetail, RoomView, ReviewView, OwnerPublic } from './kos.ts'
export type {
  OwnerPublicProfile,
  OwnerKos,
  OwnerBoard,
  BoardRoom,
  BoardSummary,
  FormerTenantArrear,
  TenancyEndPreview,
  OwnerReview,
  OwnerImage,
  ImagePresign,
} from './owner.ts'
export type { KuitansiView } from './kuitansi.ts'
export type { MeResult } from './auth.ts'
export type { KtmPresign } from './studentVerification.ts'
export type {
  ApprovedTenancyObligation,
  BookingBreakdown,
  MyTenancy,
  MyInvoice,
  MyReview,
} from './booking.ts'
export type { MyRentalApplication, OwnerRentalApplication } from './application.ts'
export type { PaymentStatusResult } from './payment.ts'
export type { MyVisit, OwnerVisit } from './visit.ts'
export type {
  MyWaitlistEntry,
  OwnerWaitlistEntry,
  WaitlistOffer,
  WaitlistStatusResult,
} from './waitlist.ts'
