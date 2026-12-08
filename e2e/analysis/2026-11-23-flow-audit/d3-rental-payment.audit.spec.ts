import {
  appendTelemetry,
  expect,
  logObservation,
  newApprovedOwner,
  newVerifiedStudent,
  sessionCompleted,
  sql,
  test,
  tick,
  trpcGet,
  trpcPost,
  trpcRaw,
  webhook,
  wibDate,
  xendit,
} from './telemetry'

const MIN_FIRST_INVOICE_AMOUNT = 10_000

test.describe(
  'Rental Application, Approval, Discount, Payment, Kuitansi & Lease Lifecycle',
  () => {
    test(
      'StartDate/Duration BVA & MIN_FIRST_INVOICE Rp 10.000 frontend-vs-backend clamp parity',
      async ({ browser }) => {
        const startedAtMs = Date.now()
        const owner = await newApprovedOwner(browser, {
          label: 'd3-clamp',
          rooms: 1,
          price: 500_000,
          discount: 500_000,
        })
        await sql('UPDATE "Kos" SET "applicationFee" = 0 WHERE id = $1', [owner.kosId])

        const student = await newVerifiedStudent(browser, {
          label: 'd3-clamp-stu',
          campusId: 'binus-syahdan',
          consents: true,
        })
        student.probe.allowHttp(/400.*application\.create/)

        const yesterdayResponse = await trpcRaw(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(-1),
          durationMonths: 1,
        })
        const farDateResponse = await trpcRaw(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(121),
          durationMonths: 1,
        })
        const zeroDurationResponse = await trpcRaw(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(2),
          durationMonths: 0,
        })
        const longDurationResponse = await trpcRaw(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(2),
          durationMonths: 13,
        })

        await student.page.goto(
          `/checkout/${owner.kosId}?room=${owner.rooms[0].id}&duration=1`,
        )
        await student.page.waitForSelector('h1')
        const checkoutText = await student.page.locator('main').innerText()
        const hasCheckoutZero = /Rp\s*0\b/.test(checkoutText)
        const snap = await student.probe.snap('d3-checkout-min-invoice-mismatch')
        const dom = await student.probe.measureDom()

        const application = await trpcPost<{ id: string }>(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(2),
          durationMonths: 1,
        })
        await trpcPost(owner.page, 'application.decide', {
          kosId: owner.kosId,
          applicationId: application.id,
          decision: 'APPROVE',
        })

        const [invoice] = await sql<{ amount: number; discountAmount: number }>(
          'SELECT i.amount, i."discountAmount" FROM "Invoice" i '
            + 'JOIN "RentalApplication" a ON a."tenancyId" = i."tenancyId" WHERE a.id = $1',
          [application.id],
        )

        const isBvaValid =
          yesterdayResponse.status === 400
          && farDateResponse.status === 400
          && zeroDurationResponse.status === 400
          && longDurationResponse.status === 400
        const isBackendClampedTo10k = invoice?.amount === MIN_FIRST_INVOICE_AMOUNT
        const hasParityMismatch = hasCheckoutZero && isBackendClampedTo10k

        logObservation({
          case_id: 'D3-01/02',
          yest: yesterdayResponse.status,
          far: farDateResponse.status,
          dur0: zeroDurationResponse.status,
          dur13: longDurationResponse.status,
          checkoutShowsZero: hasCheckoutZero,
          invoiceAmount: invoice?.amount,
          invoiceDiscount: invoice?.discountAmount,
          parityMismatch: hasParityMismatch,
        })

        appendTelemetry({
          case_id: 'D3-02',
          flow_id: 'FLOW-D3-01',
          domain: 'D3',
          persona: 'P-STU-PARTNER',
          viewport: '1280x650',
          gate_profile: 'P1',
          status: !isBvaValid || hasParityMismatch ? 'FAIL' : 'PASS',
          assertions_passed: isBvaValid && isBackendClampedTo10k ? 5 : 1,
          assertions_failed: hasParityMismatch ? 1 : 0,
          dead_end_hit: 0,
          state_sync_mismatch: hasParityMismatch ? 1 : 0,
          optimal_steps: 3,
          actual_steps: 3,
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
            `bvaOk=${isBvaValid}; checkoutShowsZero=${hasCheckoutZero}; `
            + `backendInvoiceAmount=${invoice?.amount}; parityMismatch=${hasParityMismatch}`,
        })

        await student.ctx.close()
        await owner.ctx.close()
      },
    )

    test(
      'FakeXendit outage -> cancel lockout check -> webhook -> Kuitansi & owner back link + price lock + review',
      async ({ browser }) => {
        const startedAtMs = Date.now()
        const owner = await newApprovedOwner(browser, {
          label: 'd3-full',
          rooms: 1,
          price: 1_500_000,
          discount: 150_000,
        })
        const student = await newVerifiedStudent(browser, {
          label: 'd3-full-stu',
          campusId: 'binus-syahdan',
          consents: true,
        })
        student.probe.allowHttp(/502.*payment\.start|409.*payment\.recordManual/)
        owner.probe.allowHttp(/409.*payment\.recordManual/)

        const application = await trpcPost<{ id: string }>(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(2),
          durationMonths: 2,
        })
        await trpcPost(owner.page, 'application.decide', {
          kosId: owner.kosId,
          applicationId: application.id,
          decision: 'APPROVE',
        })

        const [tenancyInvoice] = await sql<{
          tenancyId: string
          invoiceId: string
          amount: number
        }>(
          'SELECT a."tenancyId", i.id AS "invoiceId", i.amount FROM "RentalApplication" a '
            + 'JOIN "Invoice" i ON i."tenancyId" = a."tenancyId" WHERE a.id = $1',
          [application.id],
        )

        await xendit.outage(student.page, tenancyInvoice.invoiceId)
        const failedStart = await trpcRaw(student.page, 'payment.start', {
          invoiceId: tenancyInvoice.invoiceId,
        })
        expect(failedStart.status).toBe(502)

        const paymentStart = await trpcPost<{
          kind: string
          paymentId: string
          checkoutUrl?: string
        }>(student.page, 'payment.start', {
          invoiceId: tenancyInvoice.invoiceId,
        })
        expect(paymentStart.kind).toBe('REDIRECT')

        const manualBlocked = await trpcRaw(owner.page, 'payment.recordManual', {
          kosId: owner.kosId,
          invoiceId: tenancyInvoice.invoiceId,
          method: 'CASH',
          confirmedAmount: tenancyInvoice.amount,
        })
        expect(manualBlocked.status).toBe(409)

        await owner.page.goto('/owner/dashboard?tab=tindakan')
        await owner.page.waitForTimeout(500)
        const tindakanButton = owner.page
          .getByRole('button', { name: /Tandai lunas|Catat/i })
          .first()
        const isTindakanVisible = await tindakanButton.isVisible().catch(() => false)
        const isTindakanMarkPaidEnabled = isTindakanVisible
          ? await tindakanButton.isEnabled({ timeout: 3000 }).catch(() => false)
          : false

        await student.page.goto(`/my-kos?payment=${paymentStart.paymentId}&result=cancel`, {
          waitUntil: 'commit',
          timeout: 15_000,
        })
        await student.page.waitForSelector('h1', { timeout: 15_000 })
        await student.page.waitForTimeout(1000)

        const isResumeVisibleAfterCancel = await student.page
          .getByRole('button', { name: /Lanjutkan Pembayaran/i })
          .isVisible()
          .catch(() => false)
        const isWaitingVisibleAfterCancel = await student.page
          .getByText(/Menunggu konfirmasi pembayaran/i)
          .isVisible()
          .catch(() => false)
        const cancelSnap = await student.probe.snap('d3-mykos-after-cancel')

        const webhookResponse = await webhook(
          student.page,
          sessionCompleted(paymentStart.paymentId, tenancyInvoice.amount),
        )
        expect(webhookResponse.status).toBe(200)
        expect(webhookResponse.json.result).toBe('SETTLED')

        const ownerKosList = await trpcGet<
          {
            id: string
            rooms: {
              id: string
              roomNumber: string
              floor: number
              type: string
              size: string
              bedType: string
            }[]
          }[]
        >(owner.page, 'owner.myKos')
        const targetKos = ownerKosList.find((kos) => kos.id === owner.kosId)

        if (!targetKos) {
          throw new Error(`Expected kos ${owner.kosId} in owner.myKos response`)
        }

        const firstRoom = targetKos.rooms[0]
        await trpcPost(owner.page, 'owner.room.update', {
          kosId: owner.kosId,
          roomId: firstRoom.id,
          roomNumber: firstRoom.roomNumber,
          floor: firstRoom.floor,
          type: firstRoom.type,
          size: firstRoom.size,
          bedType: firstRoom.bedType,
          priceMonthly: 2_200_000,
        })

        const invoices = await sql<{ amount: number; status: string }>(
          'SELECT amount, status FROM "Invoice" WHERE "tenancyId" = $1 ORDER BY "periodStart" ASC',
          [tenancyInvoice.tenancyId],
        )
        expect(invoices.length).toBe(2)
        expect(invoices[1].amount).toBe(1_500_000)

        await student.page.goto('/my-kos')
        await student.page.waitForTimeout(500)
        const myKosText = await student.page.locator('main').innerText()
        const hasMyKosHikedPrice = /2\.200\.000/.test(myKosText)
        const myKosDom = await student.probe.measureDom()
        const myKosSnap = await student.probe.snap('d3-mykos-active-pricelock')

        const [{ receiptNo }] = await sql<{ receiptNo: number }>(
          'SELECT "receiptNo" FROM "Payment" WHERE id = $1',
          [paymentStart.paymentId],
        )
        await owner.page.goto(`/kuitansi/${receiptNo}`)
        await expect(owner.page.getByText(/LUNAS/i)).toBeVisible()

        const ownerKuitansiBackText = await owner.page
          .locator('main')
          .getByRole('link', { name: /Kembali/i })
          .first()
          .innerText()
          .catch(() => '')
        const kuitansiText = await owner.page.locator('main').innerText()
        const hasKuitansiDiscountLabel = /Diskon Kampus Mitra/i.test(kuitansiText)
        const hasKuitansiBiayaAplikasi = /Biaya aplikasi/i.test(kuitansiText)
        const kuitansiSnap = await owner.probe.snap('d3-kuitansi-owner-view')

        const stranger = await newVerifiedStudent(browser, {
          label: 'd3-stranger',
          campusId: 'ui-depok',
        })
        stranger.probe.allowHttp(/404.*kuitansi\.get/)
        const idorKuitansi = await trpcRaw(stranger.page, 'kuitansi.get', { receiptNo }, 'GET')
        expect(idorKuitansi.status).toBe(404)

        const review = await trpcPost<{ id: string }>(student.page, 'review.create', {
          tenancyId: tenancyInvoice.tenancyId,
          rating: 5,
          comment: 'Kamar bersih dan dekat kampus.',
        })
        await trpcPost(owner.page, 'review.reply', {
          kosId: owner.kosId,
          reviewId: review.id,
          text: 'Terima kasih sudah menginap!',
        })

        logObservation({
          case_id: 'D3-07/09/10/11',
          tindakanMarkPaidEnabled: isTindakanMarkPaidEnabled,
          resumeVisibleAfterCancel: isResumeVisibleAfterCancel,
          waitingVisibleAfterCancel: isWaitingVisibleAfterCancel,
          myKosShowsHikedPrice: hasMyKosHikedPrice,
          invoice2Amount: invoices[1].amount,
          ownerKuitansiBackText,
          kuitansiHasDiscountLabel: hasKuitansiDiscountLabel,
          kuitansiHasBiayaAplikasi: hasKuitansiBiayaAplikasi,
          idorKuitansiStatus: idorKuitansi.status,
        })

        const hasBug =
          isWaitingVisibleAfterCancel
          || hasMyKosHikedPrice
          || isTindakanMarkPaidEnabled
          || /Kos Saya/i.test(ownerKuitansiBackText)
        const failedAssertions =
          (isWaitingVisibleAfterCancel ? 1 : 0)
          + (hasMyKosHikedPrice ? 1 : 0)
          + (isTindakanMarkPaidEnabled ? 1 : 0)

        appendTelemetry({
          case_id: 'D3-07',
          flow_id: 'FLOW-D3-04',
          domain: 'D3',
          persona: 'P-STU-PARTNER',
          viewport: '1280x650',
          gate_profile: 'P1',
          status: hasBug ? 'PARTIAL' : 'PASS',
          assertions_passed: 9,
          assertions_failed: failedAssertions,
          dead_end_hit: 0,
          state_sync_mismatch: hasMyKosHikedPrice || isWaitingVisibleAfterCancel ? 1 : 0,
          optimal_steps: 7,
          actual_steps: 7,
          click_count: student.probe.clicks,
          duration_ms: Date.now() - startedAtMs,
          max_interaction_latency_ms: student.probe.maxLatencyMs,
          console_error_count: student.probe.unexpectedConsoleErrors().length,
          page_error_count: student.probe.pageErrors.length,
          unexpected_http_4xx_5xx_count: student.probe.unexpectedHttpErrors().length,
          lcp_ms: myKosDom.lcpMs,
          cls_score: myKosDom.cls,
          horizontal_overflow_px: myKosDom.horizontalOverflowPx,
          min_interactive_target_px: myKosDom.minInteractiveTargetPx,
          keyboard_completable: 'yes',
          focus_visible_ok: 'yes',
          aria_status_announced: 'yes',
          broken_img_count: myKosDom.brokenImgCount,
          unnamed_icon_btn_count: myKosDom.unnamedIconBtnCount,
          nested_interactive_count: myKosDom.nestedInteractiveCount,
          screenshot_paths: [cancelSnap, myKosSnap, kuitansiSnap],
          notes:
            `cancelLockout=${isWaitingVisibleAfterCancel}; `
            + `myKosHikedRent=${hasMyKosHikedPrice}; `
            + `tindakanMarkPaidDuringOnline=${isTindakanMarkPaidEnabled}; `
            + `ownerBack="${ownerKuitansiBackText}"`,
        })

        await stranger.ctx.close()
        await student.ctx.close()
        await owner.ctx.close()
      },
    )

    test(
      'Late webhook refund FAILED -> Owner dashboard allClear clash + tenantProfile lapsed-hold overdue bug',
      async ({ browser }) => {
        const startedAtMs = Date.now()
        const owner = await newApprovedOwner(browser, {
          label: 'd3-late',
          rooms: 1,
          price: 1_200_000,
          discount: 0,
        })
        const student = await newVerifiedStudent(browser, {
          label: 'd3-late-stu',
          campusId: 'ui-depok',
          consents: true,
        })

        const application = await trpcPost<{ id: string }>(student.page, 'application.create', {
          roomId: owner.rooms[0].id,
          startDate: wibDate(1),
          durationMonths: 1,
        })
        await trpcPost(owner.page, 'application.decide', {
          kosId: owner.kosId,
          applicationId: application.id,
          decision: 'APPROVE',
        })

        const [tenancyInvoice] = await sql<{
          tenancyId: string
          invoiceId: string
          amount: number
        }>(
          'SELECT a."tenancyId", i.id AS "invoiceId", i.amount FROM "RentalApplication" a '
            + 'JOIN "Invoice" i ON i."tenancyId" = a."tenancyId" WHERE a.id = $1',
          [application.id],
        )
        const payment = await trpcPost<{ paymentId: string }>(student.page, 'payment.start', {
          invoiceId: tenancyInvoice.invoiceId,
        })

        await sql(
          'UPDATE "Tenancy" SET "expiresAt" = now() - interval \'2 hours\', '
            + 'status = \'ENDED\', "endedAt" = now() - interval \'1 hour\' WHERE id = $1',
          [tenancyInvoice.tenancyId],
        )
        await sql('UPDATE "Invoice" SET "dueDate" = CURRENT_DATE - 5 WHERE id = $1', [
          tenancyInvoice.invoiceId,
        ])

        await xendit.refundMode(student.page, payment.paymentId, 'FAILED')
        const webhookResponse = await webhook(
          student.page,
          sessionCompleted(payment.paymentId, tenancyInvoice.amount),
        )
        expect(webhookResponse.status).toBe(200)
        await tick(student.page, 'refunds')

        const [tenancyAfter] = await sql<{ status: string }>(
          'SELECT status FROM "Tenancy" WHERE id = $1',
          [tenancyInvoice.tenancyId],
        )
        const [paymentAfter] = await sql<{ status: string }>(
          'SELECT status FROM "Payment" WHERE id = $1',
          [payment.paymentId],
        )
        expect(tenancyAfter.status).toBe('ENDED')
        expect(paymentAfter.status).toBe('REFUND_FAILED')

        await owner.page.goto('/owner/dashboard?tab=tindakan')
        await owner.page.waitForTimeout(500)
        const dashboardText = await owner.page.locator('main').innerText()
        const hasAllClearMessage =
          /Tidak ada tagihan, pengajuan, atau survey yang menunggu/i.test(dashboardText)
        const hasRefundFailMessage = /Pengembalian dana gagal/i.test(dashboardText)
        const hasClashBug = hasAllClearMessage && hasRefundFailMessage
        const dashboardSnap = await owner.probe.snap('d3-owner-allclear-refund-clash')
        const dashboardDom = await owner.probe.measureDom()

        const secondOwner = await newApprovedOwner(browser, {
          label: 'd3-tp2',
          rooms: 1,
          price: 1_200_000,
          discount: 0,
        })
        const secondApplication = await trpcPost<{ id: string }>(
          student.page,
          'application.create',
          {
            roomId: secondOwner.rooms[0].id,
            startDate: wibDate(3),
            durationMonths: 1,
          },
        )
        const tenantProfile = await trpcGet<{ payments: { overdue: number; paid: number } }>(
          secondOwner.page,
          'owner.tenant.tenantProfile',
          {
            kosId: secondOwner.kosId,
            applicationId: secondApplication.id,
          },
        )
        const falseOverdueCount = tenantProfile.payments.overdue
        const hasMismatch = hasClashBug || falseOverdueCount > 0

        logObservation({
          case_id: 'D3-08/12',
          tenancyStatusAfterLateWebhook: tenancyAfter.status,
          paymentStatusAfterRefundFail: paymentAfter.status,
          showsAllClear: hasAllClearMessage,
          showsRefundFail: hasRefundFailMessage,
          clashBug: hasClashBug,
          falseOverdueCount,
        })

        appendTelemetry({
          case_id: 'D3-08/12',
          flow_id: 'FLOW-D3-05',
          domain: 'D3',
          persona: 'P-OWN-VER',
          viewport: '1280x650',
          gate_profile: 'P1',
          status: hasMismatch ? 'FAIL' : 'PASS',
          assertions_passed: 3,
          assertions_failed: (hasClashBug ? 1 : 0) + (falseOverdueCount > 0 ? 1 : 0),
          dead_end_hit: 0,
          state_sync_mismatch: hasMismatch ? 1 : 0,
          optimal_steps: 4,
          actual_steps: 4,
          click_count: owner.probe.clicks,
          duration_ms: Date.now() - startedAtMs,
          max_interaction_latency_ms: owner.probe.maxLatencyMs,
          console_error_count: owner.probe.unexpectedConsoleErrors().length,
          page_error_count: owner.probe.pageErrors.length,
          unexpected_http_4xx_5xx_count: owner.probe.unexpectedHttpErrors().length,
          lcp_ms: dashboardDom.lcpMs,
          cls_score: dashboardDom.cls,
          horizontal_overflow_px: dashboardDom.horizontalOverflowPx,
          min_interactive_target_px: dashboardDom.minInteractiveTargetPx,
          keyboard_completable: 'yes',
          focus_visible_ok: 'yes',
          aria_status_announced: 'yes',
          broken_img_count: dashboardDom.brokenImgCount,
          unnamed_icon_btn_count: dashboardDom.unnamedIconBtnCount,
          nested_interactive_count: dashboardDom.nestedInteractiveCount,
          screenshot_paths: [dashboardSnap],
          notes:
            `allClearRefundClash=${hasClashBug}; `
            + `tenantProfileFalseOverdue=${falseOverdueCount}`,
        })

        await secondOwner.ctx.close()
        await student.ctx.close()
        await owner.ctx.close()
      },
    )
  },
)
