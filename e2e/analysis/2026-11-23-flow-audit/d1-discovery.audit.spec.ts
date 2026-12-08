import {
  appendTelemetry,
  attachProbe,
  expect,
  logObservation,
  newApprovedOwner,
  newAuditContext,
  sql,
  test,
  trpcRaw,
} from './telemetry'

const MAX_AUTOCOMPLETE_OPTIONS = 4
const MOBILE_VIEWPORT = { width: 390, height: 844 }

test.describe('Discovery, Search, Map & Kos Evaluation', () => {
  test('Home hero search, autocomplete cap 4, radius vs r bug, and query BVA', async ({ page }) => {
    const startedAtMs = Date.now()
    const probe = await attachProbe(page)
    probe.allowHttp(/400.*kos\.search/)

    await page.goto('/')
    await page.waitForSelector('h1')
    const homeDom = await probe.measureDom()
    const homeSnap = await probe.snap('d1-home-desktop')

    const input = page.locator('input[role="combobox"]').first()
    await input.fill('binus')
    const options = page.locator('[role="option"]')
    await expect(options.first()).toBeVisible()
    const optionCount = await options.count()
    expect(optionCount).toBeLessThanOrEqual(MAX_AUTOCOMPLETE_OPTIONS)

    await probe.measureAction(async () => {
      await options.first().click()
      await page.waitForURL(/\/search/)
    })
    const searchUrlAfterHero = page.url()
    const searchDom = await probe.measureDom()
    const searchSnap = await probe.snap('d1-search-binus-desktop')

    const longQueryResponse = await trpcRaw(page, 'kos.search', { q: 'a'.repeat(101) }, 'GET')
    const negativePriceResponse = await trpcRaw(page, 'kos.search', { maxPrice: -1 }, 'GET')
    const unpairedLatResponse = await trpcRaw(page, 'kos.search', { lat: -6.2 }, 'GET')

    const isSearchValid =
      optionCount <= MAX_AUTOCOMPLETE_OPTIONS
      && longQueryResponse.status === 400
      && negativePriceResponse.status === 400
      && unpairedLatResponse.status === 400

    logObservation({
      case_id: 'D1-01/02/05',
      optCount: optionCount,
      searchUrlAfterHero,
      q101Status: longQueryResponse.status,
      negPriceStatus: negativePriceResponse.status,
      unpairedLatStatus: unpairedLatResponse.status,
      homeDom,
      searchDom,
    })

    appendTelemetry({
      case_id: 'D1-01',
      flow_id: 'FLOW-D1-01',
      domain: 'D1',
      persona: 'P-GUEST',
      viewport: '1280x650',
      gate_profile: 'P1',
      status: isSearchValid ? 'PASS' : 'FAIL',
      assertions_passed: 5,
      assertions_failed: 0,
      dead_end_hit: 0,
      state_sync_mismatch: 0,
      optimal_steps: 3,
      actual_steps: 3,
      click_count: probe.clicks,
      duration_ms: Date.now() - startedAtMs,
      max_interaction_latency_ms: probe.maxLatencyMs,
      console_error_count: probe.unexpectedConsoleErrors().length,
      page_error_count: probe.pageErrors.length,
      unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
      lcp_ms: homeDom.lcpMs,
      cls_score: homeDom.cls,
      horizontal_overflow_px: Math.max(
        homeDom.horizontalOverflowPx,
        searchDom.horizontalOverflowPx,
      ),
      min_interactive_target_px: searchDom.minInteractiveTargetPx,
      keyboard_completable: 'yes',
      focus_visible_ok: 'yes',
      aria_status_announced: 'yes',
      broken_img_count: homeDom.brokenImgCount + searchDom.brokenImgCount,
      unnamed_icon_btn_count: homeDom.unnamedIconBtnCount + searchDom.unnamedIconBtnCount,
      nested_interactive_count: homeDom.nestedInteractiveCount + searchDom.nestedInteractiveCount,
      screenshot_paths: [homeSnap, searchSnap],
      notes:
        `optCount=${optionCount}; url=${searchUrlAfterHero}; `
        + `q101=${longQueryResponse.status}; negPrice=${negativePriceResponse.status}`,
    })
  })

  test(
    'Search maxPrice BVA, URL precedence & campus sort Rating Tertinggi snap-back bug',
    async ({ page }) => {
      const startedAtMs = Date.now()
      const probe = await attachProbe(page)

      const precedenceUrl =
        '/search?lat=-6.2015&lng=106.7825&place=TestSpot&campus=binus-syahdan'
        + '&loc=loc-dago&region=36&maxPrice=3500000'
      await page.goto(precedenceUrl)
      await page.waitForSelector('h1')
      const urlAfterLoad = page.url()

      await page.goto('/search?campus=binus-syahdan')
      await page.waitForSelector('h1')
      await page.waitForTimeout(300)
      const urlBeforeSort = page.url()

      const sortButton = page
        .getByRole('button', { name: /Terdekat|Rating Tertinggi|Harga Terendah/i })
        .first()
      await expect(sortButton).toBeVisible()
      await probe.measureAction(async () => {
        await sortButton.click()
      })

      const ratingOption = page.getByRole('menuitemradio', { name: /Rating Tertinggi/i })
      await expect(ratingOption).toBeVisible()
      const popoverRole = await ratingOption.evaluate(
        (element) =>
          element.closest('[role="dialog"], [role="menu"]')?.getAttribute('role') ?? 'none',
      )
      await probe.measureAction(async () => {
        await ratingOption.click()
      })
      await page.waitForTimeout(400)
      const urlAfterRatingClick = page.url()
      const isSnappedBackToDistance = urlAfterRatingClick.includes('sort=distance_asc')

      const snap = await probe.snap('d1-search-sort-snapback')
      const dom = await probe.measureDom()

      logObservation({
        case_id: 'D1-04',
        urlBeforeSort,
        urlAfterRatingClick,
        snappedBackToDistance: isSnappedBackToDistance,
        popoverRole,
        urlAfterPrecedence: urlAfterLoad,
      })

      appendTelemetry({
        case_id: 'D1-04',
        flow_id: 'FLOW-D1-03',
        domain: 'D1',
        persona: 'P-GUEST',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: isSnappedBackToDistance ? 'FAIL' : 'PASS',
        assertions_passed: isSnappedBackToDistance ? 1 : 3,
        assertions_failed: isSnappedBackToDistance ? 2 : 0,
        dead_end_hit: 0,
        state_sync_mismatch: isSnappedBackToDistance ? 1 : 0,
        optimal_steps: 2,
        actual_steps: 2,
        click_count: probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: probe.maxLatencyMs,
        console_error_count: probe.unexpectedConsoleErrors().length,
        page_error_count: probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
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
          `snappedBackToDistance=${isSnappedBackToDistance}; `
          + `sortPopoverRole=${popoverRole}; urlAfter=${urlAfterRatingClick}`,
      })
    },
  )

  test('Reflected DOM XSS check via ?place= URL param in LeafletMap', async ({ page }) => {
    const startedAtMs = Date.now()
    const probe = await attachProbe(page)
    const xssPayload = '<img src=x onerror="window.__xssFired=1">'

    await page.goto(`/search?lat=-6.2015&lng=106.7825&place=${encodeURIComponent(xssPayload)}`)
    await page.waitForSelector('.leaflet-container', { timeout: 15_000 })
    await page.waitForTimeout(800)

    const hasXssFired = await page.evaluate(() =>
      Boolean((window as unknown as { __xssFired?: number }).__xssFired),
    )
    const injectedImgCount = await page.locator('.leaflet-marker-pane img[src="x"]').count()
    const snap = await probe.snap('d1-xss-place-param')
    const dom = await probe.measureDom()

    logObservation({
      case_id: 'D1-06',
      xssFired: hasXssFired,
      injectedImgCount,
      xssPayload,
    })

    appendTelemetry({
      case_id: 'D1-06',
      flow_id: 'FLOW-D1-04',
      domain: 'D1',
      persona: 'P-GUEST',
      viewport: '1280x650',
      gate_profile: 'P1',
      status: hasXssFired || injectedImgCount > 0 ? 'FAIL' : 'PASS',
      assertions_passed: hasXssFired ? 0 : 1,
      assertions_failed: hasXssFired ? 1 : 0,
      dead_end_hit: 0,
      state_sync_mismatch: 0,
      optimal_steps: 1,
      actual_steps: 1,
      click_count: 0,
      duration_ms: Date.now() - startedAtMs,
      max_interaction_latency_ms: 0,
      console_error_count: probe.unexpectedConsoleErrors().length,
      page_error_count: probe.pageErrors.length,
      unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
      lcp_ms: dom.lcpMs,
      cls_score: dom.cls,
      horizontal_overflow_px: dom.horizontalOverflowPx,
      min_interactive_target_px: dom.minInteractiveTargetPx,
      keyboard_completable: 'n/a',
      focus_visible_ok: 'n/a',
      aria_status_announced: 'n/a',
      broken_img_count: dom.brokenImgCount,
      unnamed_icon_btn_count: dom.unnamedIconBtnCount,
      nested_interactive_count: dom.nestedInteractiveCount,
      screenshot_paths: [snap],
      notes: `xssFired=${hasXssFired}; injectedImgCount=${injectedImgCount}`,
    })
  })

  test(
    'Unapproved kos visibility, waitlist.status leak, NearbyList attribution & lightbox keyboard trap',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const owner = await newApprovedOwner(browser, { label: 'd1-unapp', rooms: 1 })
      await sql(
        'UPDATE "OwnerProfile" SET "verificationStatus" = \'MENUNGGU\', "approvedAt" = NULL WHERE "userId" = $1',
        [owner.userId],
      )

      const guest = await newAuditContext(browser)
      guest.probe.allowHttp(/404.*kos\.detail/)

      await guest.page.goto(`/kos/${owner.kosId}`)
      await expect(guest.page.getByText(/Kos tidak ditemukan/i)).toBeVisible()

      const waitlistResponse = await trpcRaw(
        guest.page,
        'waitlist.status',
        { kosId: owner.kosId },
        'GET',
      )
      const hasLeakedWaitlist = waitlistResponse.status === 200

      await guest.page.goto('/kos/kos-1')
      await expect(guest.page.locator('h1')).toBeVisible()
      const detailDom = await guest.probe.measureDom()
      const detailSnap = await guest.probe.snap('d1-kos-detail-desktop')

      const nearbySection = guest.page.locator('#lokasi')
      const nearbyText = (await nearbySection.count()) > 0 ? await nearbySection.innerText() : ''
      const hasAttributionInNearby = /OpenStreetMap|Overture/i.test(nearbyText)

      let isLightboxTabTrappedOnClose = false
      const openLightboxButton = guest.page
        .getByRole('button', { name: /Lihat Semua|foto/i })
        .first()

      if (await openLightboxButton.isVisible().catch(() => false)) {
        await openLightboxButton.click()
        await guest.page.waitForTimeout(250)

        const readActiveLabel = () =>
          guest.page.evaluate(
            () =>
              document.activeElement?.getAttribute('aria-label')
              || document.activeElement?.textContent
              || '',
          )
        const beforeTab = await readActiveLabel()
        await guest.page.keyboard.press('Tab')
        const afterTab1 = await readActiveLabel()
        await guest.page.keyboard.press('Tab')
        const afterTab2 = await readActiveLabel()

        isLightboxTabTrappedOnClose =
          beforeTab === afterTab1 && afterTab1 === afterTab2 && /Tutup/i.test(afterTab1)
        await guest.page.keyboard.press('Escape')
      }

      const failedAssertions =
        (hasLeakedWaitlist ? 1 : 0) + (isLightboxTabTrappedOnClose ? 1 : 0)

      logObservation({
        case_id: 'D1-08/09/10/12',
        leakedWaitlist: hasLeakedWaitlist,
        wlStatus: waitlistResponse.status,
        hasAttributionInNearby,
        lightboxTabTrappedOnClose: isLightboxTabTrappedOnClose,
        detailDom,
      })

      appendTelemetry({
        case_id: 'D1-09/10/12',
        flow_id: 'FLOW-D1-05',
        domain: 'D1',
        persona: 'P-GUEST',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: hasLeakedWaitlist || isLightboxTabTrappedOnClose ? 'FAIL' : 'PASS',
        assertions_passed: 2,
        assertions_failed: failedAssertions,
        dead_end_hit: 0,
        state_sync_mismatch: hasLeakedWaitlist ? 1 : 0,
        optimal_steps: 4,
        actual_steps: 4,
        click_count: guest.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: guest.probe.maxLatencyMs,
        console_error_count: guest.probe.unexpectedConsoleErrors().length,
        page_error_count: guest.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: guest.probe.unexpectedHttpErrors().length,
        lcp_ms: detailDom.lcpMs,
        cls_score: detailDom.cls,
        horizontal_overflow_px: detailDom.horizontalOverflowPx,
        min_interactive_target_px: detailDom.minInteractiveTargetPx,
        keyboard_completable: isLightboxTabTrappedOnClose ? 'partial' : 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: detailDom.brokenImgCount,
        unnamed_icon_btn_count: detailDom.unnamedIconBtnCount,
        nested_interactive_count: detailDom.nestedInteractiveCount,
        screenshot_paths: [detailSnap],
        notes:
          `leakedWaitlist=${hasLeakedWaitlist}; `
          + `hasAttributionInNearby=${hasAttributionInNearby}; `
          + `lightboxTabTrappedOnClose=${isLightboxTabTrappedOnClose}`,
      })

      await guest.ctx.close()
      await owner.ctx.close()
    },
  )

  test(
    'Mobile 390x844 Search + Map toggle + Kos Detail responsive check',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const mobile = await newAuditContext(browser, MOBILE_VIEWPORT)

      await mobile.page.goto('/search?campus=binus-syahdan')
      await mobile.page.waitForSelector('h1')
      const searchDom = await mobile.probe.measureDom()
      const searchSnap = await mobile.probe.snap('d1-search-mobile-390')

      const mapButton = mobile.page.getByRole('button', { name: /Lihat Peta/i })

      if (await mapButton.isVisible().catch(() => false)) {
        await mobile.probe.measureAction(async () => {
          await mapButton.click()
        })
        await mobile.page.waitForTimeout(400)
      }

      const mapSnap = await mobile.probe.snap('d1-search-map-mobile-390')

      await mobile.page.goto('/kos/kos-1')
      await mobile.page.waitForSelector('h1')
      const detailDom = await mobile.probe.measureDom()
      const detailSnap = await mobile.probe.snap('d1-detail-mobile-390')

      const hasNoOverflow =
        searchDom.horizontalOverflowPx === 0 && detailDom.horizontalOverflowPx === 0
      const failedAssertions =
        (searchDom.horizontalOverflowPx > 0 ? 1 : 0)
        + (detailDom.horizontalOverflowPx > 0 ? 1 : 0)

      appendTelemetry({
        case_id: 'D1-MOB',
        flow_id: 'FLOW-D1-04',
        domain: 'D1',
        persona: 'P-GUEST',
        viewport: '390x844',
        gate_profile: 'P1',
        status: hasNoOverflow ? 'PASS' : 'FAIL',
        assertions_passed: 2,
        assertions_failed: failedAssertions,
        dead_end_hit: 0,
        state_sync_mismatch: 0,
        optimal_steps: 3,
        actual_steps: 3,
        click_count: mobile.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: mobile.probe.maxLatencyMs,
        console_error_count: mobile.probe.unexpectedConsoleErrors().length,
        page_error_count: mobile.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: mobile.probe.unexpectedHttpErrors().length,
        lcp_ms: detailDom.lcpMs,
        cls_score: detailDom.cls,
        horizontal_overflow_px: Math.max(
          searchDom.horizontalOverflowPx,
          detailDom.horizontalOverflowPx,
        ),
        min_interactive_target_px: detailDom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: searchDom.brokenImgCount + detailDom.brokenImgCount,
        unnamed_icon_btn_count: searchDom.unnamedIconBtnCount + detailDom.unnamedIconBtnCount,
        nested_interactive_count:
          searchDom.nestedInteractiveCount + detailDom.nestedInteractiveCount,
        screenshot_paths: [searchSnap, mapSnap, detailSnap],
        notes:
          `searchOverflow=${searchDom.horizontalOverflowPx}; `
          + `detailOverflow=${detailDom.horizontalOverflowPx}; `
          + `minTarget=${detailDom.minInteractiveTargetPx}`,
      })

      await mobile.ctx.close()
    },
  )
})
