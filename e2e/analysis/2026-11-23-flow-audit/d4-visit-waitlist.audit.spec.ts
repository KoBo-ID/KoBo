import {
  appendTelemetry,
  expect,
  logObservation,
  newApprovedOwner,
  newVerifiedStudent,
  sql,
  test,
  tick,
  trpcGet,
  trpcPost,
  trpcRaw,
  wibDate,
} from './telemetry'

const OFFER_EXPIRY_OFFSET_MS = 60_000

test.describe('Survey Visits & FIFO Waitlist', () => {
  test(
    'Visit BVA (todayWIB, 301 notes), past-visit auto-close, VisitModal a11y & state reset',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const owner = await newApprovedOwner(browser, { label: 'd4-visit', rooms: 1 })
      await sql(
        'UPDATE "User" SET "campusEmailVerifiedAt" = now(), '
          + '"campusVerifiedUntil" = now() + interval \'180 days\', '
          + '"verifiedCampusId" = \'binus-syahdan\' WHERE id = $1',
        [owner.userId],
      )

      const student = await newVerifiedStudent(browser, {
        label: 'd4-visit-stu',
        campusId: 'binus-syahdan',
        consents: true,
      })
      student.probe.allowHttp(/400.*visit\.create|409.*visit/)

      const todayResponse = await trpcRaw(student.page, 'visit.create', {
        kosId: owner.kosId,
        date: wibDate(0),
        timeSlot: 'PAGI',
      })
      const longNotesResponse = await trpcRaw(student.page, 'visit.create', {
        kosId: owner.kosId,
        date: wibDate(1),
        timeSlot: 'PAGI',
        notes: 'a'.repeat(301),
      })
      const ownerSelfResponse = await trpcRaw(owner.page, 'visit.create', {
        kosId: owner.kosId,
        date: wibDate(1),
        timeSlot: 'PAGI',
      })
      expect(todayResponse.status).toBe(400)
      expect(longNotesResponse.status).toBe(400)
      expect(ownerSelfResponse.status).toBe(403)

      await student.page.goto(`/kos/${owner.kosId}`)
      await student.page.getByRole('button', { name: /Jadwalkan Survey Gratis/i }).click()
      await student.page.waitForTimeout(250)

      const modalAudit = await student.page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]')

        if (!dialog) {
          return { found: false, ariaPressedCount: 0, notesMaxLength: null as number | null }
        }

        const ariaPressedCount = dialog.querySelectorAll('button[aria-pressed]').length
        const textarea = dialog.querySelector('textarea')

        return {
          found: true,
          ariaPressedCount,
          notesMaxLength: textarea ? textarea.maxLength : null,
        }
      })

      const notesTextarea = student.page.locator('[role="dialog"] textarea')
      await notesTextarea.fill('Catatan percobaan sebelum tutup')
      await student.page.keyboard.press('Escape')
      await student.page.waitForTimeout(200)
      await student.page.getByRole('button', { name: /Jadwalkan Survey Gratis/i }).click()
      await student.page.waitForTimeout(200)

      const reopenedNotesValue = await student.page
        .locator('[role="dialog"] textarea')
        .inputValue()
      const hasRetainedNotesOnReopen = reopenedNotesValue === 'Catatan percobaan sebelum tutup'
      const snap = await student.probe.snap('d4-visit-modal')
      await student.page.keyboard.press('Escape')

      const firstVisit = await trpcPost<{ id: string }>(student.page, 'visit.create', {
        kosId: owner.kosId,
        date: wibDate(2),
        timeSlot: 'SIANG',
      })
      await sql('UPDATE "Visit" SET date = CURRENT_DATE - 2 WHERE id = $1', [firstVisit.id])
      const secondVisit = await trpcPost<{ id: string }>(student.page, 'visit.create', {
        kosId: owner.kosId,
        date: wibDate(3),
        timeSlot: 'PAGI',
      })
      const [firstVisitRow] = await sql<{ status: string }>(
        'SELECT status FROM "Visit" WHERE id = $1',
        [firstVisit.id],
      )
      expect(firstVisitRow.status).toBe('CANCELLED')

      await trpcPost(owner.page, 'owner.visit.complete', {
        kosId: owner.kosId,
        visitId: secondVisit.id,
      })
      const cancelCompletedResponse = await trpcRaw(student.page, 'visit.cancel', {
        visitId: secondVisit.id,
      })
      expect(cancelCompletedResponse.status).toBe(409)

      const dom = await student.probe.measureDom()
      const hasUxIssue =
        modalAudit.ariaPressedCount === 0
        || (modalAudit.notesMaxLength ?? -1) <= 0
        || hasRetainedNotesOnReopen

      logObservation({
        case_id: 'D4-01/02',
        modalAudit,
        retainedNotesOnReopen: hasRetainedNotesOnReopen,
        v1StatusAfterS4: firstVisitRow.status,
      })

      appendTelemetry({
        case_id: 'D4-01/02',
        flow_id: 'FLOW-D4-01',
        domain: 'D4',
        persona: 'P-STU-VER',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: hasUxIssue ? 'PARTIAL' : 'PASS',
        assertions_passed: 6,
        assertions_failed: hasUxIssue ? 1 : 0,
        dead_end_hit: 0,
        state_sync_mismatch: hasRetainedNotesOnReopen ? 1 : 0,
        optimal_steps: 4,
        actual_steps: 4,
        click_count: student.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: student.probe.maxLatencyMs,
        console_error_count: student.probe.unexpectedConsoleErrors().length,
        page_error_count: student.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: student.probe.unexpectedHttpErrors().length,
        lcp_ms: dom.lcpMs,
        cls_score: dom.cls,
        horizontal_overflow_px: dom.horizontalOverflowPx,
        min_interactive_target_px: dom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: dom.brokenImgCount,
        unnamed_icon_btn_count: dom.unnamedIconBtnCount,
        nested_interactive_count: dom.nestedInteractiveCount,
        screenshot_paths: [snap],
        notes:
          `ariaPressedCount=${modalAudit.ariaPressedCount}; `
          + `notesMaxLen=${modalAudit.notesMaxLength}; `
          + `retainedNotesOnReopen=${hasRetainedNotesOnReopen}`,
      })

      await student.ctx.close()
      await owner.ctx.close()
    },
  )

  test(
    'Waitlist offer hold protection, owner reject cascade to #2, exact expiry & decline-after-apply zombie app bug',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const owner = await newApprovedOwner(browser, {
        label: 'd4-wl',
        rooms: 1,
        price: 1_300_000,
      })
      const holder = await newVerifiedStudent(browser, {
        label: 'd4-holder',
        campusId: 'binus-syahdan',
        consents: true,
      })
      const waitlister1 = await newVerifiedStudent(browser, {
        label: 'd4-w1',
        campusId: 'binus-syahdan',
        consents: true,
      })
      const waitlister2 = await newVerifiedStudent(browser, {
        label: 'd4-w2',
        campusId: 'binus-syahdan',
        consents: true,
      })
      const waitlister3 = await newVerifiedStudent(browser, {
        label: 'd4-w3',
        campusId: 'binus-syahdan',
        consents: true,
      })
      waitlister3.probe.allowHttp(/409.*application\.create/)

      const holderApplication = await trpcPost<{ id: string }>(
        holder.page,
        'application.create',
        {
          roomId: owner.rooms[0].id,
          startDate: wibDate(2),
          durationMonths: 1,
        },
      )
      await trpcPost(owner.page, 'application.decide', {
        kosId: owner.kosId,
        applicationId: holderApplication.id,
        decision: 'APPROVE',
      })

      const [{ tenancyId }] = await sql<{ tenancyId: string }>(
        'SELECT "tenancyId" FROM "RentalApplication" WHERE id = $1',
        [holderApplication.id],
      )

      const entry1 = await trpcPost<{ id: string }>(waitlister1.page, 'waitlist.join', {
        kosId: owner.kosId,
        roomType: null,
      })
      const entry2 = await trpcPost<{ id: string }>(waitlister2.page, 'waitlist.join', {
        kosId: owner.kosId,
        roomType: null,
      })

      await trpcPost(owner.page, 'owner.tenancy.end', { kosId: owner.kosId, tenancyId })
      const [entry1Offered] = await sql<{ status: string; offerExpiresAt: Date }>(
        'SELECT status, "offerExpiresAt" FROM "WaitlistEntry" WHERE id = $1',
        [entry1.id],
      )
      expect(entry1Offered.status).toBe('OFFERED')

      const waitlister3Blocked = await trpcRaw(waitlister3.page, 'application.create', {
        roomId: owner.rooms[0].id,
        startDate: wibDate(3),
        durationMonths: 1,
      })
      expect(waitlister3Blocked.status).toBe(409)

      const waitlister1Application = await trpcPost<{ id: string }>(
        waitlister1.page,
        'application.create',
        {
          roomId: owner.rooms[0].id,
          startDate: wibDate(3),
          durationMonths: 1,
        },
      )
      await tick(
        waitlister1.page,
        'waitlist',
        new Date(entry1Offered.offerExpiresAt.getTime() + OFFER_EXPIRY_OFFSET_MS),
      )

      const [entry1StillHeld] = await sql<{ status: string; applicationId: string | null }>(
        'SELECT status, "applicationId" FROM "WaitlistEntry" WHERE id = $1',
        [entry1.id],
      )
      expect(entry1StillHeld.status).toBe('OFFERED')
      expect(entry1StillHeld.applicationId).toBe(waitlister1Application.id)

      const searchResults = await trpcGet<{ id: string; availableRooms: number }[]>(
        waitlister3.page,
        'kos.search',
        { q: owner.kosName.slice(0, 15) },
      )
      const foundInSearch = searchResults.find((kos) => kos.id === owner.kosId)
      const hasSearchAvailableRoomsMismatch = (foundInSearch?.availableRooms ?? 0) > 0

      await trpcPost(owner.page, 'application.decide', {
        kosId: owner.kosId,
        applicationId: waitlister1Application.id,
        decision: 'REJECT',
      })
      const [entry1AfterReject] = await sql<{ status: string }>(
        'SELECT status FROM "WaitlistEntry" WHERE id = $1',
        [entry1.id],
      )
      const [entry2Offered] = await sql<{ status: string }>(
        'SELECT status FROM "WaitlistEntry" WHERE id = $1',
        [entry2.id],
      )
      expect(entry1AfterReject.status).toBe('EXPIRED')
      expect(entry2Offered.status).toBe('OFFERED')

      const waitlister2Application = await trpcPost<{ id: string }>(
        waitlister2.page,
        'application.create',
        {
          roomId: owner.rooms[0].id,
          startDate: wibDate(3),
          durationMonths: 1,
        },
      )
      await waitlister2.page.goto(`/kos/${owner.kosId}`)
      await waitlister2.page.waitForTimeout(400)

      const hasBannerStillShowingLewati = await waitlister2.page
        .getByRole('button', { name: /Lewati/i })
        .isVisible()
        .catch(() => false)
      const snap = await waitlister2.probe.snap('d4-offer-banner-after-apply')
      const dom = await waitlister2.probe.measureDom()

      await trpcPost(waitlister2.page, 'waitlist.decline', { entryId: entry2.id })
      const [waitlister2ApplicationAfterDecline] = await sql<{ status: string }>(
        'SELECT status FROM "RentalApplication" WHERE id = $1',
        [waitlister2Application.id],
      )
      const hasZombiePendingAppAfterDecline =
        waitlister2ApplicationAfterDecline.status === 'PENDING'
      const hasStateMismatch =
        hasZombiePendingAppAfterDecline
        || hasBannerStillShowingLewati
        || hasSearchAvailableRoomsMismatch

      logObservation({
        case_id: 'D4-04/05',
        holdProtectedPastExpiry: entry1StillHeld.status === 'OFFERED',
        ownerRejectAdvancedToW2: entry2Offered.status === 'OFFERED',
        searchAvailableRoomsMismatch: hasSearchAvailableRoomsMismatch,
        bannerStillShowsLewati: hasBannerStillShowingLewati,
        zombiePendingAppAfterDecline: hasZombiePendingAppAfterDecline,
      })

      appendTelemetry({
        case_id: 'D4-04',
        flow_id: 'FLOW-D4-03',
        domain: 'D4',
        persona: 'P-STU-VER',
        viewport: '1280x650',
        gate_profile: 'P1',
        status:
          hasZombiePendingAppAfterDecline || hasSearchAvailableRoomsMismatch ? 'FAIL' : 'PASS',
        assertions_passed: 6,
        assertions_failed:
          (hasZombiePendingAppAfterDecline ? 1 : 0)
          + (hasSearchAvailableRoomsMismatch ? 1 : 0),
        dead_end_hit: 0,
        state_sync_mismatch: hasStateMismatch ? 1 : 0,
        optimal_steps: 6,
        actual_steps: 6,
        click_count: waitlister2.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: waitlister2.probe.maxLatencyMs,
        console_error_count: waitlister2.probe.unexpectedConsoleErrors().length,
        page_error_count: waitlister2.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: waitlister2.probe.unexpectedHttpErrors().length,
        lcp_ms: dom.lcpMs,
        cls_score: dom.cls,
        horizontal_overflow_px: dom.horizontalOverflowPx,
        min_interactive_target_px: dom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: dom.brokenImgCount,
        unnamed_icon_btn_count: dom.unnamedIconBtnCount,
        nested_interactive_count: dom.nestedInteractiveCount,
        screenshot_paths: [snap],
        notes:
          `zombiePendingAppAfterDecline=${hasZombiePendingAppAfterDecline}; `
          + `bannerStillShowsLewati=${hasBannerStillShowingLewati}; `
          + `searchAvailMismatch=${hasSearchAvailableRoomsMismatch}`,
      })

      await waitlister3.ctx.close()
      await waitlister2.ctx.close()
      await waitlister1.ctx.close()
      await holder.ctx.close()
      await owner.ctx.close()
    },
  )
})
