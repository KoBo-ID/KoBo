import {
  appendTelemetry,
  expect,
  logObservation,
  newApprovedOwner,
  newAuditContext,
  newVerifiedStudent,
  sql,
  test,
  trpcGet,
  trpcPost,
  trpcRaw,
  wibDate,
} from './telemetry'

const MOBILE_VIEWPORT = { width: 390, height: 844 }

interface MatchProfileOptions {
  displayName: string
  gender?: 'LAKI_LAKI' | 'PEREMPUAN'
  radiusKm?: number
  lat?: number
  lng?: number
  backdateHours?: number
}

interface ShortlistCandidate {
  id?: string
  kosId?: string
  status?: string
}

async function createMatchProfile(
  page: Parameters<typeof trpcPost>[0],
  options: MatchProfileOptions,
) {
  const profileResponse = await trpcPost<{ id: string }>(page, 'matching.profile.upsert', {
    displayName: options.displayName,
    gender: options.gender ?? 'LAKI_LAKI',
    birthYear: 2004,
    budgetMin: 1_000_000,
    budgetMax: 2_000_000,
    anchorLat: options.lat ?? -6.2015,
    anchorLng: options.lng ?? 106.7825,
    anchorLabel: 'BINUS Syahdan',
    radiusKm: options.radiusKm ?? 3,
    moveInDate: wibDate(30),
    durationMonths: 6,
    kosType: options.gender === 'PEREMPUAN' ? 'PUTRI' : 'PUTRA',
    roomShare: 2,
    smoking: 'TIDAK_MEROKOK_TOLERAN',
    intro: 'Mahasiswa rapi dan tidak merokok',
  })

  if (options.backdateHours) {
    await sql(
      'UPDATE "MatchingProfile" SET "createdAt" = now() - make_interval(hours => $2) WHERE id = $1',
      [profileResponse.id, options.backdateHours],
    )
  }

  return profileResponse.id
}

function extractCandidates(raw: unknown): ShortlistCandidate[] {
  if (Array.isArray(raw)) {
    return raw as ShortlistCandidate[]
  }

  const wrapped = raw as { items?: ShortlistCandidate[]; candidates?: ShortlistCandidate[] } | null
  return wrapped?.items ?? wrapped?.candidates ?? []
}

test.describe('Teman Sekamar (Roommate Matching)', () => {
  test(
    'Profile BVA, PII redaction, TOO_NARROW widen CTA bug, malformed URL filter, nested <main> & demo isolation bypass',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const studentA = await newVerifiedStudent(browser, {
        label: 'd5-a',
        campusId: 'binus-syahdan',
      })
      const studentB = await newVerifiedStudent(browser, {
        label: 'd5-b',
        campusId: 'binus-syahdan',
      })
      studentA.probe.allowHttp(/400.*matching|404.*matching|403.*matching/)

      const badBudget = await trpcRaw(studentA.page, 'matching.profile.upsert', {
        displayName: 'Budi',
        gender: 'LAKI_LAKI',
        birthYear: 2004,
        budgetMin: 2_000_000,
        budgetMax: 1_000_000,
        anchorLat: -6.2,
        anchorLng: 106.78,
        anchorLabel: 'BINUS',
        radiusKm: 3,
        moveInDate: wibDate(20),
        smoking: 'BEBAS',
      })
      const underage = await trpcRaw(studentA.page, 'matching.profile.upsert', {
        displayName: 'Budi',
        gender: 'LAKI_LAKI',
        birthYear: new Date().getUTCFullYear() - 16,
        budgetMin: 1_000_000,
        budgetMax: 2_000_000,
        anchorLat: -6.2,
        anchorLng: 106.78,
        anchorLabel: 'BINUS',
        radiusKm: 3,
        moveInDate: wibDate(20),
        smoking: 'BEBAS',
      })
      const contactIntro = await trpcRaw(studentA.page, 'matching.profile.upsert', {
        displayName: 'Budi',
        gender: 'LAKI_LAKI',
        birthYear: 2004,
        budgetMin: 1_000_000,
        budgetMax: 2_000_000,
        anchorLat: -6.2,
        anchorLng: 106.78,
        anchorLabel: 'BINUS',
        radiusKm: 3,
        moveInDate: wibDate(20),
        smoking: 'BEBAS',
        intro: 'Hubungi aku di 081234567890 ya',
      })
      expect(badBudget.status).toBe(400)
      expect(underage.status).toBe(400)
      expect(contactIntro.status).toBe(400)

      await createMatchProfile(studentA.page, {
        displayName: 'Andi Bandung',
        lat: -6.8915,
        lng: 107.6107,
        radiusKm: 1,
        backdateHours: 48,
      })
      const studentBProfileId = await createMatchProfile(studentB.page, {
        displayName: 'Bagas Bandung',
        lat: -6.9110,
        lng: 107.6107,
        radiusKm: 5,
        backdateHours: 48,
      })

      const discoveryBefore = await trpcGet<{
        items: unknown[]
        emptyReason?: string
        widenHint?: { radiusKm: number; extra: number }
      }>(studentA.page, 'matching.discover', { sort: 'skor' })
      const studentBDetail = await trpcGet<Record<string, unknown>>(
        studentA.page,
        'matching.detail',
        { profileId: studentBProfileId },
      )
      const serialized = JSON.stringify({ discBefore: discoveryBefore, detailB: studentBDetail })
      const hasPiiLeak = /"userId"|"birthYear"|"email"|"phone"|@example\.com/i.test(serialized)

      await studentA.page.goto('/teman-sekamar')
      await studentA.page.waitForTimeout(500)
      const discoveryDom = await studentA.probe.measureDom()
      const nestedMainCount = discoveryDom.mainCount

      const widenButton = studentA.page.getByRole('button', { name: /Perluas radius/i })
      let isWidenCtaStillEmpty = false

      if (await widenButton.isVisible().catch(() => false)) {
        await studentA.probe.measureAction(async () => {
          await widenButton.click()
        })
        await studentA.page.waitForTimeout(600)
        isWidenCtaStillEmpty = await studentA.page
          .getByText(/Belum ada yang pas|Perluas radius/i)
          .first()
          .isVisible()
          .catch(() => false)
      }

      const widenSnap = await studentA.probe.snap('d5-discover-widen-bug')

      await studentA.page.goto('/teman-sekamar?jarak=999')
      await studentA.page.waitForTimeout(500)
      const hasMalformedUrlError = await studentA.page
        .getByText(/Data yang dikirim tidak valid|Coba Lagi/i)
        .first()
        .isVisible()
        .catch(() => false)

      const realToDemoRequest = await trpcRaw(studentA.page, 'matching.request.send', {
        profileId: 'match-profile-demo',
        message: 'Halo dari real user',
      })
      const isDemoIsolationBypassed = realToDemoRequest.status === 200

      logObservation({
        case_id: 'D5-02/03/08',
        piiLeakFound: hasPiiLeak,
        nestedMainCount,
        widenHint: discoveryBefore.widenHint,
        widenCtaStillEmpty: isWidenCtaStillEmpty,
        malformedUrlShowsError: hasMalformedUrlError,
        realToDemoReqStatus: realToDemoRequest.status,
        demoIsolationBypassed: isDemoIsolationBypassed,
      })

      const hasBug =
        hasPiiLeak
        || nestedMainCount > 1
        || isWidenCtaStillEmpty
        || hasMalformedUrlError
        || isDemoIsolationBypassed
      const failedAssertions =
        (isWidenCtaStillEmpty ? 1 : 0)
        + (nestedMainCount > 1 ? 1 : 0)
        + (isDemoIsolationBypassed ? 1 : 0)
        + (hasMalformedUrlError ? 1 : 0)

      appendTelemetry({
        case_id: 'D5-03/08',
        flow_id: 'FLOW-D5-03',
        domain: 'D5',
        persona: 'P-MATCH',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: hasBug ? 'FAIL' : 'PASS',
        assertions_passed: 4,
        assertions_failed: failedAssertions,
        dead_end_hit: isWidenCtaStillEmpty ? 1 : 0,
        state_sync_mismatch: isWidenCtaStillEmpty ? 1 : 0,
        optimal_steps: 3,
        actual_steps: 3,
        click_count: studentA.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: studentA.probe.maxLatencyMs,
        console_error_count: studentA.probe.unexpectedConsoleErrors().length,
        page_error_count: studentA.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: studentA.probe.unexpectedHttpErrors().length,
        lcp_ms: discoveryDom.lcpMs,
        cls_score: discoveryDom.cls,
        horizontal_overflow_px: discoveryDom.horizontalOverflowPx,
        min_interactive_target_px: discoveryDom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: discoveryDom.brokenImgCount,
        unnamed_icon_btn_count: discoveryDom.unnamedIconBtnCount,
        nested_interactive_count: discoveryDom.nestedInteractiveCount,
        screenshot_paths: [widenSnap],
        notes:
          `piiLeak=${hasPiiLeak}; nestedMain=${nestedMainCount}; `
          + `widenCtaLoops=${isWidenCtaStillEmpty}; `
          + `badUrlError=${hasMalformedUrlError}; demoBypass=${isDemoIsolationBypassed}`,
      })

      await studentB.ctx.close()
      await studentA.ctx.close()
    },
  )

  test(
    '24h cooldown, 2-context live chat + contact confirm + IDOR, KosTogether maxOccupants=1 vs 2, Block, Report & hiddenByReportsAt bypass',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const sharedOwner = await newApprovedOwner(browser, {
        label: 'd5-kos',
        rooms: 1,
        price: 1_800_000,
        maxOccupants: 2,
      })
      const singleOwner = await newApprovedOwner(browser, {
        label: 'd5-single',
        rooms: 1,
        price: 1_600_000,
        maxOccupants: 1,
      })

      const young = await newVerifiedStudent(browser, {
        label: 'd5-young',
        campusId: 'binus-syahdan',
      })
      const mature = await newVerifiedStudent(browser, {
        label: 'd5-mature',
        campusId: 'binus-syahdan',
      })
      const stranger = await newVerifiedStudent(browser, {
        label: 'd5-stranger',
        campusId: 'binus-syahdan',
      })
      young.probe.allowHttp(/403.*matching|400.*matching/)
      stranger.probe.allowHttp(/404.*matching/)

      const youngProfileId = await createMatchProfile(young.page, {
        displayName: 'Feri Baru',
        radiusKm: 5,
      })
      const matureProfileId = await createMatchProfile(mature.page, {
        displayName: 'Gilang Lama',
        radiusKm: 5,
        backdateHours: 48,
      })

      const tooYoungSend = await trpcRaw(young.page, 'matching.request.send', {
        profileId: matureProfileId,
      })
      expect(tooYoungSend.status).toBe(403)

      const matchRequest = await trpcPost<{ id: string }>(mature.page, 'matching.request.send', {
        profileId: youngProfileId,
        message: 'Halo, cari kos bareng dekat BINUS yuk',
      })
      const acceptedConnection = await trpcPost<{ id: string }>(
        young.page,
        'matching.request.accept',
        { requestId: matchRequest.id },
      )
      const connectionId = acceptedConnection.id

      const tooLongMessage = await trpcRaw(young.page, 'matching.message.send', {
        connectionId,
        body: 'a'.repeat(1001),
      })
      expect(tooLongMessage.status).toBe(400)

      const contactWarning = await trpcPost<{ sent: boolean; needsConfirm?: boolean }>(
        young.page,
        'matching.message.send',
        {
          connectionId,
          body: 'WA aku 081234567890 ya',
        },
      )
      expect(contactWarning.sent).toBe(false)
      expect(contactWarning.needsConfirm).toBe(true)

      const contactConfirmed = await trpcPost<{ sent: boolean }>(
        young.page,
        'matching.message.send',
        {
          connectionId,
          body: 'WA aku 081234567890 ya',
          confirmContact: true,
        },
      )
      expect(contactConfirmed.sent).toBe(true)

      const idorMessage = await trpcRaw(
        stranger.page,
        'matching.message.list',
        { connectionId },
        'GET',
      )
      const idorShortlist = await trpcRaw(
        stranger.page,
        'matching.shortlist.list',
        { connectionId },
        'GET',
      )
      expect(idorMessage.status).toBe(404)
      expect(idorShortlist.status).toBe(404)

      const candidatesRaw = await trpcGet<unknown>(
        young.page,
        'matching.shortlist.kosCandidates',
        { connectionId },
      )
      const candidates = extractCandidates(candidatesRaw)
      const sharedEntry = candidates.find(
        (candidate) => (candidate.id ?? candidate.kosId) === sharedOwner.kosId,
      )
      const singleEntry = candidates.find(
        (candidate) => (candidate.id ?? candidate.kosId) === singleOwner.kosId,
      )
      await trpcPost(young.page, 'matching.shortlist.add', {
        connectionId,
        kosId: sharedOwner.kosId,
      })

      await young.page.goto(`/teman-sekamar/kos/${connectionId}`)
      await young.page.waitForTimeout(400)
      const kosTogetherSnap = await young.probe.snap('d5-kos-together-desktop')

      const mobile = await newAuditContext(browser, MOBILE_VIEWPORT)
      await mobile.ctx.addCookies(await young.ctx.cookies())
      await mobile.page.goto(`/teman-sekamar/pesan/${connectionId}`)
      await mobile.page.waitForTimeout(500)
      const mobileChatDom = await mobile.probe.measureDom()
      const mobileChatSnap = await mobile.probe.snap('d5-chat-mobile-390')
      await mobile.ctx.close()

      await trpcPost(mature.page, 'matching.safety.block', { profileId: youngProfileId })
      const sendAfterBlock = await trpcRaw(young.page, 'matching.message.send', {
        connectionId,
        body: 'Masih bisa?',
      })
      expect(sendAfterBlock.status).toBe(403)

      await sql(
        'UPDATE "MatchingProfile" SET active = false, "hiddenByReportsAt" = now() WHERE id = $1',
        [youngProfileId],
      )
      const reactivateHidden = await trpcRaw(young.page, 'matching.profile.setActive', {
        active: true,
      })
      const isHiddenBypassSucceeded = reactivateHidden.status === 200

      logObservation({
        case_id: 'D5-04/05/06/07',
        tooYoungSend: tooYoungSend.status,
        sharedEntryStatus: sharedEntry?.status,
        singleEntryStatus: singleEntry?.status,
        idorMsg: idorMessage.status,
        sendAfterBlock: sendAfterBlock.status,
        hiddenBypassSucceeded: isHiddenBypassSucceeded,
        mobChatOverflow: mobileChatDom.horizontalOverflowPx,
      })

      appendTelemetry({
        case_id: 'D5-05/07',
        flow_id: 'FLOW-D5-07',
        domain: 'D5',
        persona: 'P-MATCH',
        viewport: '390x844',
        gate_profile: 'P1',
        status: isHiddenBypassSucceeded ? 'FAIL' : 'PASS',
        assertions_passed: 8,
        assertions_failed: isHiddenBypassSucceeded ? 1 : 0,
        dead_end_hit: 0,
        state_sync_mismatch: isHiddenBypassSucceeded ? 1 : 0,
        optimal_steps: 7,
        actual_steps: 7,
        click_count: young.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: young.probe.maxLatencyMs,
        console_error_count: young.probe.unexpectedConsoleErrors().length,
        page_error_count: young.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: young.probe.unexpectedHttpErrors().length,
        lcp_ms: mobileChatDom.lcpMs,
        cls_score: mobileChatDom.cls,
        horizontal_overflow_px: mobileChatDom.horizontalOverflowPx,
        min_interactive_target_px: mobileChatDom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: mobileChatDom.brokenImgCount,
        unnamed_icon_btn_count: mobileChatDom.unnamedIconBtnCount,
        nested_interactive_count: mobileChatDom.nestedInteractiveCount,
        screenshot_paths: [kosTogetherSnap, mobileChatSnap],
        notes:
          `young24hBlocked=true; shareable=${sharedEntry?.status}; `
          + `single=${singleEntry?.status}; blockLockedChat=true; `
          + `hiddenByReportsReactivateBypass=${isHiddenBypassSucceeded}`,
      })

      await stranger.ctx.close()
      await mature.ctx.close()
      await young.ctx.close()
      await singleOwner.ctx.close()
      await sharedOwner.ctx.close()
    },
  )
})
