// -*- mode: Bluespec; -*-
/**
 * Formal specification of the Agent Introspection telemetry pipeline:
 *   producer events (some carrying raw secrets / home paths / exposure metadata)
 *     -> edge scrubber (telemetry/protocol/otlp-scrub.ts, redact.ts)
 *     -> bounded local disk spool + single-flight flusher (telemetry/relay/spool.ts)
 *     -> gateway dedup (telemetry/gateway/server.ts)
 *     -> ClickHouse ReplacingMergeTree(loaded_at) (packages/facts/sql/001_tables.sql)
 *     -> incremental daily_anchor_rollups refreshers (packages/facts/rollups.ts, packages/facts/rollups-ddl.ts, packages/facts/sql/006_rollups.sql)
 *
 * Verified invariants:
 *   - noRawSecretOrPathEgress
 *   - boundedSpoolCapacity
 *   - noDoubleCountedRollups
 *   - eventualDeliveryWhenHealthy
 */
module relay_spool_and_rollups {

  // ---------------------------------------------------------------------------
  // Protocol bounds
  // ---------------------------------------------------------------------------
  pure val MAX_SPOOL: int = 4
  pure val MAX_EVENTS: int = 8
  pure val DAYS: Set[int] = Set(1, 2, 3)
  pure val COSTS: Set[int] = Set(1, 2, 5)
  // Mirrors ROLLUP_TODAY_DAYS = 2 in packages/facts/rollups-ddl.ts
  pure val ROLLUP_TODAY_WINDOW: int = 2

  // ---------------------------------------------------------------------------
  // Data types
  // ---------------------------------------------------------------------------
  type RawEvent = {
    id: int,
    day: int,
    cost: int,
    hasRawSecret: bool,
    hasHomePath: bool,
    hasExposureMeta: bool,
  }

  type ScrubbedEvent = {
    id: int,
    day: int,
    cost: int,
    hasRawSecret: bool,
    hasHomePath: bool,
    // Second-order exposure metadata (x.exposure_kinds / x.exposure_snippet)
    // must never carry raw secret values or unredacted home paths.
    exposureRawLeaked: bool,
    exposureTagged: bool,
  }

  type SpoolEntry = {
    ev: ScrubbedEvent,
    attempts: int,
  }

  type ChRow = {
    ev: ScrubbedEvent,
    loadedAt: int,
  }

  type RollupRow = {
    day: int,
    eventCount: int,
    totalCost: int,
    refreshedAt: int,
  }

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  // Edge scrubber executed in relay.mjs before any bytes hit disk or network.
  // Strips raw secrets and home paths from both primary payload and second-order
  // exposure metadata while preserving redacted exposure tags.
  pure def scrubEvent(raw: RawEvent): ScrubbedEvent = {
    id: raw.id,
    day: raw.day,
    cost: raw.cost,
    hasRawSecret: false,
    hasHomePath: false,
    exposureRawLeaked: false,
    exposureTagged: raw.hasRawSecret or raw.hasHomePath or raw.hasExposureMeta,
  }

  pure def isScrubbedClean(ev: ScrubbedEvent): bool =
    not(ev.hasRawSecret) and not(ev.hasHomePath) and not(ev.exposureRawLeaked)

  pure def spoolIdsOf(entries: List[SpoolEntry]): Set[int] =
    entries.foldl(Set(), (acc, e) => acc.union(Set(e.ev.id)))

  pure def chIdsOf(rows: Set[ChRow]): Set[int] =
    rows.map(r => r.ev.id)

  // ClickHouse ReplacingMergeTree(loaded_at) FINAL projection:
  // deduplicates multiple versions of the same logical event ID.
  pure def chFinalById(rows: Set[ChRow]): int -> ChRow =
    rows.fold(Map(), (acc, r) =>
      if (acc.keys().contains(r.ev.id)) {
        if (r.loadedAt >= acc.get(r.ev.id).loadedAt) acc.put(r.ev.id, r) else acc
      } else {
        acc.put(r.ev.id, r)
      }
    )

  pure def chFinalEventsForDay(rows: Set[ChRow], d: int): Set[ScrubbedEvent] = {
    val finalMap = chFinalById(rows)
    finalMap.keys()
      .filter(id => finalMap.get(id).ev.day == d)
      .map(id => finalMap.get(id).ev)
  }

  pure def sumEventCost(evs: Set[ScrubbedEvent]): int =
    evs.fold(0, (acc, ev) => acc + ev.cost)

  pure def maxLoadedAtForDay(rows: Set[ChRow], d: int): int =
    rows.filter(r => r.ev.day == d)
      .fold(0, (acc, r) => if (r.loadedAt > acc) r.loadedAt else acc)

  // ClickHouse daily_anchor_rollups ReplacingMergeTree(refreshed_at) FINAL projection.
  pure def rollupFinalByDay(rows: Set[RollupRow]): int -> RollupRow =
    rows.fold(Map(), (acc, r) =>
      if (acc.keys().contains(r.day)) {
        if (r.refreshedAt >= acc.get(r.day).refreshedAt) acc.put(r.day, r) else acc
      } else {
        acc.put(r.day, r)
      }
    )

  pure def buildRollupRow(rows: Set[ChRow], d: int, ts: int): RollupRow = {
    val dayEvs = chFinalEventsForDay(rows, d)
    {
      day: d,
      eventCount: dayEvs.size(),
      totalCost: sumEventCost(dayEvs),
      refreshedAt: ts,
    }
  }

  pure def removeFirstMatching(entries: List[SpoolEntry], targetId: int): List[SpoolEntry] =
    if (entries.length() == 0) {
      List()
    } else if (entries[0].ev.id == targetId) {
      entries.slice(1, entries.length())
    } else {
      entries
    }

  // ---------------------------------------------------------------------------
  // State variables
  // ---------------------------------------------------------------------------
  var nextEventId: int
  var clock: int
  var currentDay: int
  var upstreamHealthy: bool
  var flushLockHeld: bool
  var spool: List[SpoolEntry]
  var inFlight: Set[ScrubbedEvent]
  var gatewayDedupIds: Set[int]
  var chLog: Set[ChRow]
  var rollupLog: Set[RollupRow]
  // Ghost state for exact end-to-end delivery accounting
  var acceptedIds: Set[int]
  var lostEvictedIds: Set[int]

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------
  action init = all {
    nextEventId' = 1,
    clock' = 1,
    currentDay' = 1,
    upstreamHealthy' = true,
    flushLockHeld' = false,
    spool' = List(),
    inFlight' = Set(),
    gatewayDedupIds' = Set(),
    chLog' = Set(),
    rollupLog' = Set(),
    acceptedIds' = Set(),
    lostEvictedIds' = Set(),
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  // 1. Producer emits an event (current day or late straddle-day arrival).
  //    Edge scrubber sanitizes secrets, home paths, and exposure metadata
  //    before writing to the bounded ring-buffer spool.
  action produceEvent(day: int, cost: int, hasSecret: bool, hasPath: bool, hasExpMeta: bool): bool = all {
    nextEventId <= MAX_EVENTS,
    day <= currentDay,
    val raw: RawEvent = {
      id: nextEventId,
      day: day,
      cost: cost,
      hasRawSecret: hasSecret,
      hasHomePath: hasPath,
      hasExposureMeta: hasExpMeta,
    }
    val scrubbed = scrubEvent(raw)
    val entry: SpoolEntry = { ev: scrubbed, attempts: 0 }
    val needEvict = spool.length() >= MAX_SPOOL
    val evictedHeadId = if (needEvict) spool[0].ev.id else 0
    val chIds = chIdsOf(chLog)
    val inFlightIds = inFlight.map(e => e.id)
    val nextSpool =
      if (needEvict) spool.slice(1, spool.length()).append(entry)
      else spool.append(entry)
    // Only count an eviction as lost if the event is not already durably in ClickHouse
    // or actively in-flight to the gateway.
    val nextLost =
      if (needEvict and not(chIds.contains(evictedHeadId)) and not(inFlightIds.contains(evictedHeadId)))
        lostEvictedIds.union(Set(evictedHeadId))
      else
        lostEvictedIds
    all {
      nextEventId' = nextEventId + 1,
      spool' = nextSpool,
      acceptedIds' = acceptedIds.union(Set(raw.id)),
      lostEvictedIds' = nextLost,
      clock' = clock + 1,
      currentDay' = currentDay,
      upstreamHealthy' = upstreamHealthy,
      flushLockHeld' = flushLockHeld,
      inFlight' = inFlight,
      gatewayDedupIds' = gatewayDedupIds,
      chLog' = chLog,
      rollupLog' = rollupLog,
    }
  }

  // 2. Single-flight flusher acquires flush.lock and attempts to send head of spool.
  //    When upstream is down, increments attempt counter and leaves item spooled.
  action startFlushHead: bool = all {
    not(flushLockHeld),
    spool.length() > 0,
    val firstItem = spool[0]
    if (upstreamHealthy) {
      all {
        flushLockHeld' = true,
        inFlight' = inFlight.union(Set(firstItem.ev)),
        spool' = spool,
        clock' = clock + 1,
      }
    } else {
      val retried: SpoolEntry = { ev: firstItem.ev, attempts: firstItem.attempts + 1 }
      all {
        flushLockHeld' = false,
        inFlight' = inFlight,
        spool' = List(retried).concat(spool.slice(1, spool.length())),
        clock' = clock + 1,
      }
    },
    nextEventId' = nextEventId,
    currentDay' = currentDay,
    upstreamHealthy' = upstreamHealthy,
    gatewayDedupIds' = gatewayDedupIds,
    chLog' = chLog,
    rollupLog' = rollupLog,
    acceptedIds' = acceptedIds,
    lostEvictedIds' = lostEvictedIds,
  }

  // 3. Gateway ingests an in-flight event and returns 200 ACK.
  //    Models both gateway-level dedup hit and duplicate ReplacingMergeTree insert
  //    (e.g., if gateway restarted and lost its in-memory dedup set).
  action gatewayAck(ev: ScrubbedEvent, forceDuplicateInsert: bool): bool = all {
    inFlight.contains(ev),
    val alreadySeen = gatewayDedupIds.contains(ev.id)
    val shouldInsertCh = not(alreadySeen) or forceDuplicateInsert
    val nextChLog =
      if (shouldInsertCh) chLog.union(Set({ ev: ev, loadedAt: clock }))
      else chLog
    all {
      chLog' = nextChLog,
      gatewayDedupIds' = gatewayDedupIds.union(Set(ev.id)),
      inFlight' = inFlight.exclude(Set(ev)),
      spool' = removeFirstMatching(spool, ev.id),
      flushLockHeld' = false,
      clock' = clock + 1,
      nextEventId' = nextEventId,
      currentDay' = currentDay,
      upstreamHealthy' = upstreamHealthy,
      rollupLog' = rollupLog,
      acceptedIds' = acceptedIds,
      lostEvictedIds' = lostEvictedIds,
    }
  }

  // 4. Relay crashes mid-flush AFTER the gateway persisted the event to ClickHouse
  //    but BEFORE deleting the spooled file. Stale lock is recovered; the next flush
  //    will re-send the same event (testing idempotency & dedup).
  action crashAfterGatewayPersist(ev: ScrubbedEvent): bool = all {
    inFlight.contains(ev),
    flushLockHeld,
    chLog' = chLog.union(Set({ ev: ev, loadedAt: clock })),
    gatewayDedupIds' = gatewayDedupIds.union(Set(ev.id)),
    inFlight' = inFlight.exclude(Set(ev)),
    // Spool file intentionally remains un-deleted -> retry will duplicate-send.
    spool' = spool,
    flushLockHeld' = false,
    clock' = clock + 1,
    nextEventId' = nextEventId,
    currentDay' = currentDay,
    upstreamHealthy' = upstreamHealthy,
    rollupLog' = rollupLog,
    acceptedIds' = acceptedIds,
    lostEvictedIds' = lostEvictedIds,
  }

  // 5. Relay or network drops mid-flush BEFORE gateway persists the event.
  //    If the item is still in spool it will be retried; if already evicted from
  //    spool while in-flight, record it as lost.
  action crashBeforeGateway(ev: ScrubbedEvent): bool = all {
    inFlight.contains(ev),
    flushLockHeld,
    val stillSpooled = spoolIdsOf(spool).contains(ev.id)
    val alreadyInCh = chIdsOf(chLog).contains(ev.id)
    val nextLost =
      if (not(stillSpooled) and not(alreadyInCh)) lostEvictedIds.union(Set(ev.id))
      else lostEvictedIds
    all {
      inFlight' = inFlight.exclude(Set(ev)),
      flushLockHeld' = false,
      lostEvictedIds' = nextLost,
      clock' = clock + 1,
      nextEventId' = nextEventId,
      currentDay' = currentDay,
      upstreamHealthy' = upstreamHealthy,
      spool' = spool,
      gatewayDedupIds' = gatewayDedupIds,
      chLog' = chLog,
      rollupLog' = rollupLog,
      acceptedIds' = acceptedIds,
    }
  }

  // 6. Gateway restarts and drops its in-memory dedup cache (ClickHouse RMT must still dedup).
  action gatewayRestart: bool = all {
    gatewayDedupIds.size() > 0,
    gatewayDedupIds' = Set(),
    clock' = clock + 1,
    nextEventId' = nextEventId,
    currentDay' = currentDay,
    upstreamHealthy' = upstreamHealthy,
    flushLockHeld' = flushLockHeld,
    spool' = spool,
    inFlight' = inFlight,
    chLog' = chLog,
    rollupLog' = rollupLog,
    acceptedIds' = acceptedIds,
    lostEvictedIds' = lostEvictedIds,
  }

  // 7. Upstream outage / recovery toggle.
  action toggleUpstream: bool = all {
    upstreamHealthy' = not(upstreamHealthy),
    clock' = clock + 1,
    nextEventId' = nextEventId,
    currentDay' = currentDay,
    flushLockHeld' = flushLockHeld,
    spool' = spool,
    inFlight' = inFlight,
    gatewayDedupIds' = gatewayDedupIds,
    chLog' = chLog,
    rollupLog' = rollupLog,
    acceptedIds' = acceptedIds,
    lostEvictedIds' = lostEvictedIds,
  }

  // 8. UTC calendar day rolls over (enables straddle-day late arrivals).
  action advanceDay: bool = all {
    currentDay < 3,
    currentDay' = currentDay + 1,
    clock' = clock + 1,
    nextEventId' = nextEventId,
    upstreamHealthy' = upstreamHealthy,
    flushLockHeld' = flushLockHeld,
    spool' = spool,
    inFlight' = inFlight,
    gatewayDedupIds' = gatewayDedupIds,
    chLog' = chLog,
    rollupLog' = rollupLog,
    acceptedIds' = acceptedIds,
    lostEvictedIds' = lostEvictedIds,
  }

  // 9. Incremental hourly refresher (refresh_daily_anchor_rollups_today):
  //    appends ReplacingMergeTree(refreshed_at) rows for days within ROLLUP_TODAY_WINDOW.
  action refreshRollupsToday: bool = all {
    val windowDays = DAYS.filter(d => d <= currentDay and d > currentDay - ROLLUP_TODAY_WINDOW)
    val newRows = windowDays.map(d => buildRollupRow(chLog, d, clock))
    all {
      rollupLog' = rollupLog.union(newRows),
      clock' = clock + 1,
      nextEventId' = nextEventId,
      currentDay' = currentDay,
      upstreamHealthy' = upstreamHealthy,
      flushLockHeld' = flushLockHeld,
      spool' = spool,
      inFlight' = inFlight,
      gatewayDedupIds' = gatewayDedupIds,
      chLog' = chLog,
      acceptedIds' = acceptedIds,
      lostEvictedIds' = lostEvictedIds,
    }
  }

  // 10. Daily history refresher (refresh_daily_anchor_rollups_history):
  //     re-refreshes all days up to currentDay (handling straddle-day late arrivals).
  action refreshRollupsHistory: bool = all {
    val windowDays = DAYS.filter(d => d <= currentDay)
    val newRows = windowDays.map(d => buildRollupRow(chLog, d, clock))
    all {
      rollupLog' = rollupLog.union(newRows),
      clock' = clock + 1,
      nextEventId' = nextEventId,
      currentDay' = currentDay,
      upstreamHealthy' = upstreamHealthy,
      flushLockHeld' = flushLockHeld,
      spool' = spool,
      inFlight' = inFlight,
      gatewayDedupIds' = gatewayDedupIds,
      chLog' = chLog,
      acceptedIds' = acceptedIds,
      lostEvictedIds' = lostEvictedIds,
    }
  }

  // ---------------------------------------------------------------------------
  // Next-state relation
  // ---------------------------------------------------------------------------
  action step = any {
    nondet d = DAYS.oneOf()
    nondet c = COSTS.oneOf()
    nondet sec = Set(true, false).oneOf()
    nondet path = Set(true, false).oneOf()
    nondet exp = Set(true, false).oneOf()
    produceEvent(d, c, sec, path, exp),

    startFlushHead,

    all {
      inFlight.size() > 0,
      nondet ev = inFlight.oneOf()
      nondet dup = Set(true, false).oneOf()
      gatewayAck(ev, dup),
    },

    all {
      inFlight.size() > 0,
      nondet ev = inFlight.oneOf()
      crashAfterGatewayPersist(ev),
    },

    all {
      inFlight.size() > 0,
      nondet ev = inFlight.oneOf()
      crashBeforeGateway(ev),
    },

    gatewayRestart,
    toggleUpstream,
    advanceDay,
    refreshRollupsToday,
    refreshRollupsHistory,
  }

  // ---------------------------------------------------------------------------
  // Formal invariants
  // ---------------------------------------------------------------------------

  // Invariant 1: ZERO unscrubbed secrets, home paths, or raw second-order
  // exposure metadata ever cross the edge into spool, in-flight HTTP, or ClickHouse.
  val noRawSecretOrPathEgress: bool = and {
    spool.foldl(true, (ok, e) => ok and isScrubbedClean(e.ev)),
    inFlight.forall(ev => isScrubbedClean(ev)),
    chLog.forall(r => isScrubbedClean(r.ev)),
  }

  // Invariant 2: Bounded ring-buffer capacity holds even under prolonged outages.
  val boundedSpoolCapacity: bool =
    spool.length() <= MAX_SPOOL

  // Invariant 3: Rollups never double-count logical events across duplicate sends,
  // crashes, gateway restarts, or repeated today/history refreshes; and any day
  // refreshed after its latest ClickHouse write matches the exact deduplicated set.
  val noDoubleCountedRollups: bool = {
    val finals = rollupFinalByDay(rollupLog)
    finals.keys().forall(d => {
      val row = finals.get(d)
      val dayEvs = chFinalEventsForDay(chLog, d)
      val exactCount = dayEvs.size()
      val exactCost = sumEventCost(dayEvs)
      val caughtUp = maxLoadedAtForDay(chLog, d) <= row.refreshedAt
      and {
        row.eventCount <= exactCount,
        row.totalCost <= exactCost,
        caughtUp implies (row.eventCount == exactCount and row.totalCost == exactCost),
      }
    })
  }

  // Invariant 4: Every non-evicted event is conserved across {spool, inFlight, ClickHouse},
  // and once upstream is healthy and the spool drains cleanly, every non-evicted event
  // is present in ClickHouse without loss.
  val eventualDeliveryWhenHealthy: bool = {
    val expected = acceptedIds.exclude(lostEvictedIds)
    val inPipeline = spoolIdsOf(spool).union(inFlight.map(e => e.id)).union(chIdsOf(chLog))
    val chIds = chIdsOf(chLog)
    and {
      expected == inPipeline,
      (upstreamHealthy and spool.length() == 0 and inFlight.size() == 0) implies (chIds == expected),
    }
  }

  val allInvariants: bool = and {
    noRawSecretOrPathEgress,
    boundedSpoolCapacity,
    noDoubleCountedRollups,
    eventualDeliveryWhenHealthy,
  }

  // ---------------------------------------------------------------------------
  // Executable scenario tests (verified via `quint test`)
  // ---------------------------------------------------------------------------

  // Scenario: prolonged outage fills ring buffer, upstream recovers, crash-after-send
  // causes duplicate retry + gateway restart, straddle-day late event arrives, and
  // history refresh reconciles exact deduplicated rollups.
  run outageCrashStraddleDayTest = {
    init
      .then(toggleUpstream) // upstream down
      .then(produceEvent(1, 2, true, true, true))   // id=1 (secret + home path)
      .then(produceEvent(1, 5, false, true, false)) // id=2
      .then(produceEvent(1, 1, true, false, false)) // id=3
      .then(produceEvent(1, 2, false, false, true)) // id=4
      .then(produceEvent(1, 5, true, true, false))  // id=5 -> evicts id=1 (spool stays <= 4)
      .then(startFlushHead)                         // fails while upstream down
      .then(toggleUpstream)                         // upstream recovers
      .then(startFlushHead)                         // sends id=2
      .then(crashAfterGatewayPersist(spool[0].ev))  // CH persisted id=2, spool still holds id=2
      .then(gatewayRestart)                         // gateway forgets dedup cache
      .then(startFlushHead)                         // duplicate retry of id=2
      .then(gatewayAck(spool[0].ev, true))          // CH gets 2nd version of id=2
      .then(startFlushHead)                         // sends id=3
      .then(gatewayAck(spool[0].ev, false))
      .then(startFlushHead)                         // sends id=4
      .then(gatewayAck(spool[0].ev, false))
      .then(startFlushHead)                         // sends id=5
      .then(gatewayAck(spool[0].ev, false))
      .then(refreshRollupsToday)                    // day 1 rollup: ids {2,3,4,5}, cost=13
      .then(advanceDay)                             // UTC day 2
      .then(produceEvent(1, 2, true, false, true))  // id=6: straddle-day late arrival for day 1!
      .then(startFlushHead)
      .then(gatewayAck(spool[0].ev, false))
      .then(refreshRollupsHistory)                  // re-refresh picks up late id=6 -> count=5, cost=15
      .then(all {
        assert(allInvariants),
        assert(spool.length() == 0),
        assert(rollupFinalByDay(rollupLog).get(1).eventCount == 5),
        assert(rollupFinalByDay(rollupLog).get(1).totalCost == 15),
        assert(lostEvictedIds == Set(1)),
        init,
      })
  }
}
