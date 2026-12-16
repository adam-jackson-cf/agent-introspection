// -*- mode: Bluespec; -*-
/**
 * Formal specification of multi-hop Codex & Antigravity subagent delegation trees,
 * cost attribution conservation, bucket inheritance, and delegation_topology
 * child-count reconciliation.
 *
 * Maps to:
 *   - src/agent_introspection/facts/sql/004_derived.sql (delegation_topology)
 *   - src/agent_introspection/facts/sql/005_diagnostics.sql
 *       (codex_spawn_edges LEFT ANTI JOIN task_windows, 4-hop ancestor walk e1..e4,
 *        is_subagent = 1 tasked children, subagent_cost_usd rollup, with_session_ctx
 *        project_bucket inheritance)
 *   - src/agent_introspection/facts/sql/select_daily_rollups.sql
 *
 * Verified invariants:
 *   - exactCostConservation
 *   - noChildCountDoubleCount
 *   - validBucketInheritance
 *   - acyclicParentChain
 */
module subagent_cost_conservation {

  // ---------------------------------------------------------------------------
  // Protocol bounds & domains
  // ---------------------------------------------------------------------------
  pure val MAX_SESSIONS: int = 7
  // Matches the 4-hop ancestor walk (e1 -> e2 -> e3 -> e4) in 005_diagnostics.sql
  pure val MAX_DEPTH: int = 4
  pure val HARNESSES: Set[str] = Set("codex", "antigravity-cli")
  pure val BUCKETS: Set[str] = Set("unattributed", "scratch:tmp", "repo:alpha", "repo:beta")
  pure val COSTS: Set[int] = Set(0, 2, 5, 10)

  // ---------------------------------------------------------------------------
  // Data types
  // ---------------------------------------------------------------------------
  type Session = {
    id: int,
    harness: str,
    // 0 means root session; >0 points to parent session ID
    parentId: int,
    depth: int,
    // Root sessions always have a task_outcomes row; child sessions may either
    // own their own task_outcomes row (is_subagent = 1) or be untasked threads
    // whose spend rolls up into the nearest tasked ancestor's subagent_cost_usd.
    hasTaskRow: bool,
    ownBucket: str,
    rawCost: int,
    // Telemetry signal availability on this session when acting as a parent
    // (models Antigravity emitting both invoke_subagent spans and linked child edges)
    emitsSpanEdges: bool,
    emitsLinkedEdges: bool,
    // How this child was observed by its parent
    spanObserved: bool,
    linkedObserved: bool,
  }

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  pure def isRepoBucket(b: str): bool =
    b == "repo:alpha" or b == "repo:beta"

  pure def isNonUnattributed(b: str): bool =
    b != "unattributed"

  // Nearest tasked ancestor resolution mirroring 005_diagnostics.sql:
  //   codex_spawn_edges = codex_spawn_sessions LEFT ANTI JOIN task_windows
  // Because tasked children are removed from codex_spawn_edges, an untasked
  // session walks up at most 4 hops (e1..e4) and stops at the first ancestor
  // that owns a task_outcomes row.
  pure def untaskedParentEdge(sessMap: int -> Session, sid: int): int =
    if (not(sessMap.keys().contains(sid))) {
      0
    } else {
      val s = sessMap.get(sid)
      // LEFT ANTI JOIN task_windows: tasked sessions have NO outgoing rollup edge
      if (s.hasTaskRow) 0 else s.parentId
    }

  pure def resolveOwnerTaskId(sessMap: int -> Session, sid: int): int =
    if (not(sessMap.keys().contains(sid))) {
      0
    } else if (sessMap.get(sid).hasTaskRow) {
      sid
    } else {
      val p1 = untaskedParentEdge(sessMap, sid)
      val p2 = if (p1 != 0) untaskedParentEdge(sessMap, p1) else 0
      val p3 = if (p2 != 0) untaskedParentEdge(sessMap, p2) else 0
      val p4 = if (p3 != 0) untaskedParentEdge(sessMap, p3) else 0
      if (p4 != 0) p4
      else if (p3 != 0) p3
      else if (p2 != 0) p2
      else p1
    }

  // subagent_cost_usd rolled up into a tasked session `tid` from its untasked descendants
  pure def subagentRollupCost(sessMap: int -> Session, tid: int): int =
    sessMap.keys()
      .filter(sid => sid != tid and not(sessMap.get(sid).hasTaskRow) and resolveOwnerTaskId(sessMap, sid) == tid)
      .fold(0, (acc, sid) => acc + sessMap.get(sid).rawCost)

  // Total cost attributed to a single task row (own spend + untasked descendant rollup).
  // Both root tasks (is_subagent = 0) and tasked subagent threads (is_subagent = 1)
  // contribute their own task_outcomes row; neither double-counts the other.
  pure def taskAttributedCost(sessMap: int -> Session, tid: int): int =
    sessMap.get(tid).rawCost + subagentRollupCost(sessMap, tid)

  pure def totalRawSpend(sessMap: int -> Session): int =
    sessMap.keys().fold(0, (acc, sid) => acc + sessMap.get(sid).rawCost)

  pure def totalAttributedSpend(sessMap: int -> Session): int =
    sessMap.keys()
      .filter(sid => sessMap.get(sid).hasTaskRow)
      .fold(0, (acc, tid) => acc + taskAttributedCost(sessMap, tid))

  // Antigravity delegation_topology child-count reconciliation (004_derived.sql):
  //   if(sum(linked_child_sessions) > 0, sum(linked_child_sessions), sum(span_child_sessions))
  pure def directChildren(sessMap: int -> Session, pid: int): Set[int] =
    sessMap.keys().filter(sid => sessMap.get(sid).parentId == pid)

  pure def spanChildCount(sessMap: int -> Session, pid: int): int =
    directChildren(sessMap, pid).filter(sid => sessMap.get(sid).spanObserved).size()

  pure def linkedChildCount(sessMap: int -> Session, pid: int): int =
    directChildren(sessMap, pid).filter(sid => sessMap.get(sid).linkedObserved).size()

  pure def reconciledAgyChildCount(sessMap: int -> Session, pid: int): int = {
    val linked = linkedChildCount(sessMap, pid)
    val spans = spanChildCount(sessMap, pid)
    if (linked > 0) linked else spans
  }

  // Ancestor chain walk up to MAX_DEPTH hops (returns list of ancestor IDs excluding self).
  pure def ancestorChain(sessMap: int -> Session, sid: int): List[int] = {
    val p1 = if (sessMap.keys().contains(sid)) sessMap.get(sid).parentId else 0
    val p2 = if (p1 != 0 and sessMap.keys().contains(p1)) sessMap.get(p1).parentId else 0
    val p3 = if (p2 != 0 and sessMap.keys().contains(p2)) sessMap.get(p2).parentId else 0
    val p4 = if (p3 != 0 and sessMap.keys().contains(p3)) sessMap.get(p3).parentId else 0
    val l1 = if (p1 != 0) List(p1) else List()
    val l2 = if (p2 != 0) l1.append(p2) else l1
    val l3 = if (p3 != 0) l2.append(p3) else l2
    if (p4 != 0) l3.append(p4) else l3
  }

  // First ancestor bucket matching a predicate (nearest ancestor wins).
  pure def nearestAncestorBucket(sessMap: int -> Session, sid: int, repoOnly: bool): str = {
    val chain = ancestorChain(sessMap, sid)
    chain.foldl("unattributed", (found, aid) =>
      if (found != "unattributed") {
        found
      } else {
        val b = sessMap.get(aid).ownBucket
        if (repoOnly) {
          if (isRepoBucket(b)) b else "unattributed"
        } else {
          if (isNonUnattributed(b)) b else "unattributed"
        }
      }
    )
  }

  // Effective bucket resolution mirroring with_session_ctx in 005_diagnostics.sql:
  //   1. Own repo:* bucket
  //   2. Inherited ancestor repo:* bucket (for linked children)
  //   3. Own scratch:* bucket
  //   4. Inherited ancestor scratch:* bucket (for linked children)
  //   5. "unattributed"
  pure def effectiveBucket(sessMap: int -> Session, sid: int): str = {
    val s = sessMap.get(sid)
    val own = s.ownBucket
    val ancRepo = if (s.parentId != 0) nearestAncestorBucket(sessMap, sid, true) else "unattributed"
    val ancAny = if (s.parentId != 0) nearestAncestorBucket(sessMap, sid, false) else "unattributed"
    if (isRepoBucket(own)) own
    else if (isRepoBucket(ancRepo)) ancRepo
    else if (isNonUnattributed(own)) own
    else if (isNonUnattributed(ancAny)) ancAny
    else "unattributed"
  }

  // Walk parent pointers up to MAX_SESSIONS steps and verify we terminate at root (0)
  // with no repeated node.
  pure def parentWalkTerminatesAcyclic(sessMap: int -> Session, startId: int): bool = {
    val initState = { curr: startId, visited: Set(), cycle: false }
    val finalState = 1.to(MAX_SESSIONS + 1).fold(initState, (st, _step) =>
      if (st.cycle or st.curr == 0) {
        st
      } else if (st.visited.contains(st.curr) or not(sessMap.keys().contains(st.curr))) {
        { curr: st.curr, visited: st.visited, cycle: true }
      } else {
        {
          curr: sessMap.get(st.curr).parentId,
          visited: st.visited.union(Set(st.curr)),
          cycle: false,
        }
      }
    )
    not(finalState.cycle) and finalState.curr == 0
  }

  // ---------------------------------------------------------------------------
  // State variables
  // ---------------------------------------------------------------------------
  var sessions: int -> Session
  var nextSessionId: int

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------
  action init = all {
    sessions' = Map(),
    nextSessionId' = 1,
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  // 1. Spawn a new depth-0 root session (always owns a task_outcomes row).
  action spawnRootSession(
    harness: str,
    ownBucket: str,
    cost: int,
    emitsSpan: bool,
    emitsLinked: bool
  ): bool = all {
    nextSessionId <= MAX_SESSIONS,
    // At least one delegation telemetry channel is active for Antigravity parents
    emitsSpan or emitsLinked,
    val sid = nextSessionId
    val root: Session = {
      id: sid,
      harness: harness,
      parentId: 0,
      depth: 0,
      hasTaskRow: true,
      ownBucket: ownBucket,
      rawCost: cost,
      emitsSpanEdges: emitsSpan,
      emitsLinkedEdges: emitsLinked,
      spanObserved: false,
      linkedObserved: false,
    }
    all {
      sessions' = sessions.put(sid, root),
      nextSessionId' = nextSessionId + 1,
    }
  }

  // 2. Spawn a child session under an existing parent (up to MAX_DEPTH = 4).
  //    Child may be either tasked (owns task_outcomes row, is_subagent = 1) or
  //    untasked (rolls spend up into nearest tasked ancestor).
  action spawnChildSession(
    parentId: int,
    hasTaskRow: bool,
    ownBucket: str,
    cost: int,
    emitsSpan: bool,
    emitsLinked: bool
  ): bool = all {
    nextSessionId <= MAX_SESSIONS,
    sessions.keys().contains(parentId),
    sessions.get(parentId).depth < MAX_DEPTH,
    emitsSpan or emitsLinked,
    val parent = sessions.get(parentId)
    val sid = nextSessionId
    val child: Session = {
      id: sid,
      harness: parent.harness,
      parentId: parentId,
      depth: parent.depth + 1,
      hasTaskRow: hasTaskRow,
      ownBucket: ownBucket,
      rawCost: cost,
      emitsSpanEdges: emitsSpan,
      emitsLinkedEdges: emitsLinked,
      spanObserved: parent.emitsSpanEdges,
      linkedObserved: parent.emitsLinkedEdges,
    }
    all {
      sessions' = sessions.put(sid, child),
      nextSessionId' = nextSessionId + 1,
    }
  }

  // 3. Record incremental LLM usage spend on any existing session.
  action recordLlmUsage(sid: int, deltaCost: int): bool = all {
    sessions.keys().contains(sid),
    deltaCost > 0,
    val s = sessions.get(sid)
    val updated: Session = { ...s, rawCost: s.rawCost + deltaCost }
    all {
      sessions' = sessions.put(sid, updated),
      nextSessionId' = nextSessionId,
    }
  }

  // 4. An untasked child thread crosses a task boundary and gains its own
  //    task_outcomes row (is_subagent = 1). Its spend (and any untasked subtree
  //    beneath it) atomically shifts from its ancestor's subagent_cost_usd to
  //    its own task row via LEFT ANTI JOIN task_windows.
  action promoteChildToTasked(sid: int): bool = all {
    sessions.keys().contains(sid),
    not(sessions.get(sid).hasTaskRow),
    val s = sessions.get(sid)
    val updated: Session = { ...s, hasTaskRow: true }
    all {
      sessions' = sessions.put(sid, updated),
      nextSessionId' = nextSessionId,
    }
  }

  // 5. Late workdir/bucket attribution arrives for an existing session.
  action resolveSessionBucket(sid: int, bucket: str): bool = all {
    sessions.keys().contains(sid),
    sessions.get(sid).ownBucket == "unattributed",
    bucket != "unattributed",
    val s = sessions.get(sid)
    val updated: Session = { ...s, ownBucket: bucket }
    all {
      sessions' = sessions.put(sid, updated),
      nextSessionId' = nextSessionId,
    }
  }

  // ---------------------------------------------------------------------------
  // Next-state relation
  // ---------------------------------------------------------------------------
  action step = any {
    nondet h = HARNESSES.oneOf()
    nondet b = BUCKETS.oneOf()
    nondet c = COSTS.oneOf()
    nondet es = Set(true, false).oneOf()
    nondet el = Set(true, false).oneOf()
    spawnRootSession(h, b, c, es, el),

    all {
      sessions.keys().size() > 0,
      nondet pid = sessions.keys().oneOf()
      nondet tasked = Set(true, false).oneOf()
      nondet b = BUCKETS.oneOf()
      nondet c = COSTS.oneOf()
      nondet es = Set(true, false).oneOf()
      nondet el = Set(true, false).oneOf()
      spawnChildSession(pid, tasked, b, c, es, el),
    },

    all {
      sessions.keys().size() > 0,
      nondet sid = sessions.keys().oneOf()
      nondet dc = Set(1, 3, 7).oneOf()
      recordLlmUsage(sid, dc),
    },

    all {
      sessions.keys().size() > 0,
      nondet sid = sessions.keys().oneOf()
      promoteChildToTasked(sid),
    },

    all {
      sessions.keys().size() > 0,
      nondet sid = sessions.keys().oneOf()
      nondet b = Set("scratch:tmp", "repo:alpha", "repo:beta").oneOf()
      resolveSessionBucket(sid, b),
    },
  }

  // ---------------------------------------------------------------------------
  // Formal invariants
  // ---------------------------------------------------------------------------

  // Invariant 1: Total attributed spend across root tasks + is_subagent = 1 tasks
  // equals exact raw LLM spend (zero double-counting, zero dropped spend), and
  // every untasked session resolves to a valid tasked ancestor.
  val exactCostConservation: bool = and {
    totalAttributedSpend(sessions) == totalRawSpend(sessions),
    sessions.keys().forall(sid => {
      val owner = resolveOwnerTaskId(sessions, sid)
      sessions.keys().contains(owner) and sessions.get(owner).hasTaskRow
    }),
  }

  // Invariant 2: For Antigravity sessions, reconciled spawned_child_sessions equals
  // the exact true direct child count — never double-counting span + linked signals.
  val noChildCountDoubleCount: bool =
    sessions.keys().forall(pid => {
      val p = sessions.get(pid)
      if (p.harness == "antigravity-cli") {
        val trueCount = directChildren(sessions, pid).size()
        val spans = spanChildCount(sessions, pid)
        val linked = linkedChildCount(sessions, pid)
        val reconciled = reconciledAgyChildCount(sessions, pid)
        and {
          reconciled == trueCount,
          (spans > 0 and linked > 0) implies (reconciled < spans + linked),
        }
      } else {
        true
      }
    })

  // Invariant 3: Every linked child session inherits a non-unattributed ancestor
  // bucket whenever any ancestor has one (and inherits a repo:* bucket whenever
  // any ancestor has a repo:* bucket and the child lacks its own repo:* bucket).
  val validBucketInheritance: bool =
    sessions.keys().forall(sid => {
      val s = sessions.get(sid)
      if (s.parentId == 0) {
        true
      } else {
        val eff = effectiveBucket(sessions, sid)
        val ancAny = nearestAncestorBucket(sessions, sid, false)
        val ancRepo = nearestAncestorBucket(sessions, sid, true)
        and {
          isNonUnattributed(ancAny) implies isNonUnattributed(eff),
          isRepoBucket(ancRepo) implies isRepoBucket(eff),
        }
      }
    })

  // Invariant 4: Parent pointers never form cycles, never self-loop, and strictly
  // decrease depth until reaching a depth-0 root session.
  val acyclicParentChain: bool =
    sessions.keys().forall(sid => {
      val s = sessions.get(sid)
      and {
        s.parentId != sid,
        (s.parentId == 0) implies (s.depth == 0),
        (s.parentId != 0) implies (
          sessions.keys().contains(s.parentId)
          and s.depth == sessions.get(s.parentId).depth + 1
          and s.depth <= MAX_DEPTH
        ),
        parentWalkTerminatesAcyclic(sessions, sid),
      }
    })

  val allInvariants: bool = and {
    exactCostConservation,
    noChildCountDoubleCount,
    validBucketInheritance,
    acyclicParentChain,
  }

  // ---------------------------------------------------------------------------
  // Executable scenario tests (verified via `quint test`)
  // ---------------------------------------------------------------------------

  // Scenario: 4-hop Codex tree mixing untasked and tasked children, plus dynamic
  // promotion of an intermediate child to tasked, verifying exact cost conservation
  // and multi-hop bucket inheritance.
  run fourHopCodexMixedTreeTest = {
    init
      .then(spawnRootSession("codex", "repo:alpha", 10, true, true))       // id=1 (root, tasked)
      .then(spawnChildSession(1, false, "unattributed", 5, true, true))    // id=2 (d=1, untasked -> rolls to 1)
      .then(spawnChildSession(2, true, "scratch:tmp", 4, true, true))      // id=3 (d=2, tasked -> own row, inherits repo:alpha)
      .then(spawnChildSession(3, false, "unattributed", 3, true, true))    // id=4 (d=3, untasked -> rolls to 3, NOT 1!)
      .then(spawnChildSession(4, false, "unattributed", 2, true, true))    // id=5 (d=4, untasked -> rolls to 3!)
      .then(all {
        assert(allInvariants),
        // Root id=1 owns its own 10 + untasked id=2's 5 = 15
        assert(taskAttributedCost(sessions, 1) == 15),
        // Tasked child id=3 owns its own 4 + untasked id=4 (3) + id=5 (2) = 9
        assert(taskAttributedCost(sessions, 3) == 9),
        // Total = 15 + 9 = 24 == 10 + 5 + 4 + 3 + 2
        assert(totalAttributedSpend(sessions) == 24),
        assert(effectiveBucket(sessions, 5) == "repo:alpha"),
        // Now promote id=2 to tasked: its 5 moves off root id=1 onto id=2's own row
        promoteChildToTasked(2),
      })
      .then(all {
        assert(allInvariants),
        assert(taskAttributedCost(sessions, 1) == 10),
        assert(taskAttributedCost(sessions, 2) == 5),
        assert(taskAttributedCost(sessions, 3) == 9),
        assert(totalAttributedSpend(sessions) == 24),
        init,
      })
  }

  // Scenario: Antigravity parent emitting BOTH invoke_subagent spans AND linked
  // child session edges never double-counts spawned_child_sessions.
  run antigravityReconciliationTest = {
    init
      .then(spawnRootSession("antigravity-cli", "repo:beta", 10, true, true)) // id=1 (both span + linked)
      .then(spawnChildSession(1, true, "unattributed", 6, true, true))        // id=2
      .then(spawnChildSession(1, false, "unattributed", 4, true, true))       // id=3
      .then(all {
        assert(allInvariants),
        assert(spanChildCount(sessions, 1) == 2),
        assert(linkedChildCount(sessions, 1) == 2),
        assert(reconciledAgyChildCount(sessions, 1) == 2),
        assert(totalAttributedSpend(sessions) == 20),
        assert(effectiveBucket(sessions, 2) == "repo:beta"),
        assert(effectiveBucket(sessions, 3) == "repo:beta"),
        init,
      })
  }
}
