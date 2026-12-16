// -*- mode: Bluespec; -*-
/**
 * Formal specification of the Agent Rails `land-gate` trunk integration queue
 * and `ci-gate` SHA-keyed result cache protocol.
 *
 * Models:
 *   - Concurrent trunk submissions & force-resubmit after terminal state
 *   - Stage-1 qualification (code review + ci-gate)
 *   - Stage-2 single-writer rebase onto moving origin/main + re-qualification
 *     on the exact rebased SHA
 *   - Bounded repair rounds (MAX_ROUNDS = 3) and bounded transient retries
 *   - Cancellation at any pre-merge point (releasing the Stage-2 lock)
 *   - ci-gate SHA cache distinguishing deterministic code failures from
 *     transient infra/credential failures (preventing cache poisoning)
 *
 * Verified invariants:
 *   - onlyQualifiedHeadMerges
 *   - noTransientCachePoisoning
 *   - noStuckIntegratingJob
 *   - cancelledJobNeverMerges
 */
module land_gate_trunk_queue {

  // ---------------------------------------------------------------------------
  // Protocol bounds & constants
  // ---------------------------------------------------------------------------
  pure val BRANCHES: Set[int] = Set(1, 2)
  pure val MAX_JOBS: int = 4
  pure val MAX_ROUNDS: int = 3
  pure val MAX_TRANSIENT_RETRIES: int = 2
  pure val MAX_EXTERNAL_PUSHES: int = 2

  pure val TERMINAL_STATUSES: Set[str] = Set("merged", "blocked", "failed", "cancelled")
  pure val STAGE2_STATUSES: Set[str] = Set("s2_rebase", "s2_qualify")
  pure val VALID_CACHE_VALUES: Set[str] = Set("pass", "det_fail")

  // ---------------------------------------------------------------------------
  // Data types
  // ---------------------------------------------------------------------------
  type CommitMeta = {
    sha: int,
    parent: int,
    // 0 for initial main commit or external push; >0 for land-gate job commits
    jobId: int,
    hasCodeBug: bool,
    reviewClean: bool,
  }

  type Job = {
    id: int,
    branchId: int,
    status: str,
    headSha: int,
    baseSha: int,
    rounds: int,
    transientRetries: int,
    s1ReviewOk: bool,
    s1CiOk: bool,
    s2ReviewOk: bool,
    s2CiOk: bool,
    // Sticky ghost marker: once cancelled, never transitions back or merges
    wasCancelled: bool,
    mergedSha: int,
  }

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------
  pure def isTerminal(status: str): bool =
    TERMINAL_STATUSES.contains(status)

  pure def isInStage2(status: str): bool =
    STAGE2_STATUSES.contains(status)

  pure def hasActiveJobForBranch(jobMap: int -> Job, bid: int): bool =
    jobMap.keys().exists(jid =>
      jobMap.get(jid).branchId == bid and not(isTerminal(jobMap.get(jid).status))
    )

  pure def listContains(xs: List[int], target: int): bool =
    xs.foldl(false, (acc, x) => acc or x == target)

  pure def listLast(xs: List[int]): int =
    if (xs.length() == 0) 0 else xs[xs.length() - 1]

  // ---------------------------------------------------------------------------
  // State variables
  // ---------------------------------------------------------------------------
  var mainHead: int
  var mainHistory: List[int]
  var nextSha: int
  var commits: int -> CommitMeta
  var nextJobId: int
  var jobs: int -> Job
  // Single-writer Stage-2 integration lock (0 = unlocked, >0 = holding jobId)
  var integratingJobId: int
  // SHA-keyed ci-gate cache: maps SHA -> "pass" | "det_fail" ONLY
  var ciCache: int -> str
  // Set of SHAs that passed code review with 0 blocking findings
  var reviewPassedShas: Set[int]
  // Transient infra/credential health flag (false => transient_err, never cached)
  var infraHealthy: bool
  var externalPushes: int

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------
  action init = all {
    mainHead' = 1,
    mainHistory' = List(1),
    nextSha' = 2,
    commits' = Map(1 -> {
      sha: 1,
      parent: 0,
      jobId: 0,
      hasCodeBug: false,
      reviewClean: true,
    }),
    nextJobId' = 1,
    jobs' = Map(),
    integratingJobId' = 0,
    ciCache' = Map(),
    reviewPassedShas' = Set(),
    infraHealthy' = true,
    externalPushes' = 0,
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  // 1. Submit a new trunk landing job for a branch (also models force-resubmit
  //    once any prior job for that branch has reached a terminal state).
  action submitJob(branchId: int, hasBug: bool, reviewClean: bool): bool = all {
    nextJobId <= MAX_JOBS,
    not(hasActiveJobForBranch(jobs, branchId)),
    val jid = nextJobId
    val sha = nextSha
    val commit: CommitMeta = {
      sha: sha,
      parent: mainHead,
      jobId: jid,
      hasCodeBug: hasBug,
      reviewClean: reviewClean,
    }
    val job: Job = {
      id: jid,
      branchId: branchId,
      status: "queued",
      headSha: sha,
      baseSha: mainHead,
      rounds: 0,
      transientRetries: 0,
      s1ReviewOk: false,
      s1CiOk: false,
      s2ReviewOk: false,
      s2CiOk: false,
      wasCancelled: false,
      mergedSha: 0,
    }
    all {
      nextJobId' = nextJobId + 1,
      nextSha' = nextSha + 1,
      commits' = commits.put(sha, commit),
      jobs' = jobs.put(jid, job),
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      integratingJobId' = integratingJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 2. Dequeue a job into Stage-1 qualification (runs concurrently across jobs).
  action startStage1(jid: int): bool = all {
    jobs.keys().contains(jid),
    jobs.get(jid).status == "queued",
    val job = jobs.get(jid)
    all {
      jobs' = jobs.put(jid, { ...job, status: "s1_qualify" }),
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      integratingJobId' = integratingJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 3. Stage-1 code review on job.headSha.
  action stage1Review(jid: int): bool = all {
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s1_qualify",
      not(job.s1ReviewOk),
      val meta = commits.get(job.headSha)
      if (meta.reviewClean) {
        all {
          reviewPassedShas' = reviewPassedShas.union(Set(job.headSha)),
          jobs' = jobs.put(jid, { ...job, s1ReviewOk: true }),
        }
      } else if (job.rounds < MAX_ROUNDS) {
        all {
          reviewPassedShas' = reviewPassedShas,
          jobs' = jobs.put(jid, { ...job, status: "s1_repair", rounds: job.rounds + 1 }),
        }
      } else {
        all {
          reviewPassedShas' = reviewPassedShas,
          jobs' = jobs.put(jid, { ...job, status: "blocked" }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      integratingJobId' = integratingJobId,
      ciCache' = ciCache,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 4. Stage-1 ci-gate on job.headSha with SHA-keyed result cache.
  //    Transient infra/credential failures NEVER write to ciCache.
  action stage1CiGate(jid: int): bool = all {
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s1_qualify",
      not(job.s1CiOk),
      val sha = job.headSha
      val meta = commits.get(sha)
      if (ciCache.keys().contains(sha)) {
        val cached = ciCache.get(sha)
        if (cached == "pass") {
          all {
            ciCache' = ciCache,
            jobs' = jobs.put(jid, { ...job, s1CiOk: true }),
          }
        } else if (job.rounds < MAX_ROUNDS) {
          all {
            ciCache' = ciCache,
            jobs' = jobs.put(jid, { ...job, status: "s1_repair", rounds: job.rounds + 1 }),
          }
        } else {
          all {
            ciCache' = ciCache,
            jobs' = jobs.put(jid, { ...job, status: "failed" }),
          }
        }
      } else if (not(infraHealthy)) {
        // Transient infra/credential error: DO NOT cache! Retry up to bound, then fail cleanly.
        if (job.transientRetries < MAX_TRANSIENT_RETRIES) {
          all {
            ciCache' = ciCache,
            jobs' = jobs.put(jid, { ...job, transientRetries: job.transientRetries + 1 }),
          }
        } else {
          all {
            ciCache' = ciCache,
            jobs' = jobs.put(jid, { ...job, status: "failed" }),
          }
        }
      } else if (meta.hasCodeBug) {
        // Deterministic code failure: safe to cache for this SHA.
        val nextStatus = if (job.rounds < MAX_ROUNDS) "s1_repair" else "failed"
        val nextRounds = if (job.rounds < MAX_ROUNDS) job.rounds + 1 else job.rounds
        all {
          ciCache' = ciCache.put(sha, "det_fail"),
          jobs' = jobs.put(jid, { ...job, status: nextStatus, rounds: nextRounds }),
        }
      } else {
        // Deterministic pass: safe to cache for this SHA.
        all {
          ciCache' = ciCache.put(sha, "pass"),
          jobs' = jobs.put(jid, { ...job, s1CiOk: true }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      integratingJobId' = integratingJobId,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 5. Repair round produces a new commit SHA and returns to Stage-1 qualification.
  action repairCommit(jid: int, bugStillPresent: bool, reviewNowClean: bool): bool = all {
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s1_repair",
      val newSha = nextSha
      val commit: CommitMeta = {
        sha: newSha,
        parent: mainHead,
        jobId: jid,
        hasCodeBug: bugStillPresent,
        reviewClean: reviewNowClean,
      }
      all {
        nextSha' = nextSha + 1,
        commits' = commits.put(newSha, commit),
        jobs' = jobs.put(jid, {
          ...job,
          status: "s1_qualify",
          headSha: newSha,
          baseSha: mainHead,
          transientRetries: 0,
          s1ReviewOk: false,
          s1CiOk: false,
          s2ReviewOk: false,
          s2CiOk: false,
        }),
        mainHead' = mainHead,
        mainHistory' = mainHistory,
        nextJobId' = nextJobId,
        integratingJobId' = integratingJobId,
        ciCache' = ciCache,
        reviewPassedShas' = reviewPassedShas,
        infraHealthy' = infraHealthy,
        externalPushes' = externalPushes,
      }
    }
  }

  // 6. Stage-1 qualified job acquires the single-writer Stage-2 trunk lock.
  action acquireStage2(jid: int): bool = all {
    integratingJobId == 0,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s1_qualify",
      job.s1ReviewOk,
      job.s1CiOk,
      integratingJobId' = jid,
      jobs' = jobs.put(jid, {
        ...job,
        status: "s2_rebase",
        transientRetries: 0,
        s2ReviewOk: false,
        s2CiOk: false,
      }),
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 7. Stage-2 rebase onto current origin/main.
  //    - If baseSha == mainHead, commit is already qualified on mainHead -> fast path.
  //    - If baseSha != mainHead and rebase succeeds, produces a fresh rebasedSha
  //      that MUST be re-qualified (both review and ci-gate) before fast-forward.
  //    - If rebase conflicts, releases Stage-2 lock and marks job blocked.
  action stage2Rebase(jid: int, conflictFree: bool, rebaseBug: bool, rebaseReviewClean: bool): bool = all {
    integratingJobId == jid,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s2_rebase",
      if (job.baseSha == mainHead and commits.get(job.headSha).parent == mainHead) {
        // Already based on current mainHead and already qualified on exact headSha.
        all {
          nextSha' = nextSha,
          commits' = commits,
          integratingJobId' = integratingJobId,
          jobs' = jobs.put(jid, {
            ...job,
            status: "s2_qualify",
            s2ReviewOk: reviewPassedShas.contains(job.headSha),
            s2CiOk: ciCache.keys().contains(job.headSha) and ciCache.get(job.headSha) == "pass",
          }),
        }
      } else if (conflictFree) {
        // Rebase onto moving origin/main -> brand new SHA, must re-qualify!
        val rebasedSha = nextSha
        val rebasedCommit: CommitMeta = {
          sha: rebasedSha,
          parent: mainHead,
          jobId: jid,
          hasCodeBug: rebaseBug,
          reviewClean: rebaseReviewClean,
        }
        all {
          nextSha' = nextSha + 1,
          commits' = commits.put(rebasedSha, rebasedCommit),
          integratingJobId' = integratingJobId,
          jobs' = jobs.put(jid, {
            ...job,
            status: "s2_qualify",
            headSha: rebasedSha,
            baseSha: mainHead,
            transientRetries: 0,
            s2ReviewOk: false,
            s2CiOk: false,
          }),
        }
      } else {
        // Merge conflict -> release lock and block job.
        all {
          nextSha' = nextSha,
          commits' = commits,
          integratingJobId' = 0,
          jobs' = jobs.put(jid, { ...job, status: "blocked" }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 8. Stage-2 review re-qualification on the exact rebased SHA.
  action stage2Review(jid: int): bool = all {
    integratingJobId == jid,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s2_qualify",
      not(job.s2ReviewOk),
      val meta = commits.get(job.headSha)
      if (meta.reviewClean) {
        all {
          reviewPassedShas' = reviewPassedShas.union(Set(job.headSha)),
          integratingJobId' = integratingJobId,
          jobs' = jobs.put(jid, { ...job, s2ReviewOk: true }),
        }
      } else if (job.rounds < MAX_ROUNDS) {
        all {
          reviewPassedShas' = reviewPassedShas,
          integratingJobId' = 0,
          jobs' = jobs.put(jid, { ...job, status: "s1_repair", rounds: job.rounds + 1 }),
        }
      } else {
        all {
          reviewPassedShas' = reviewPassedShas,
          integratingJobId' = 0,
          jobs' = jobs.put(jid, { ...job, status: "blocked" }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 9. Stage-2 ci-gate re-qualification on the exact rebased SHA.
  //    Transient infra/credential errors NEVER poison ciCache.
  action stage2CiGate(jid: int): bool = all {
    integratingJobId == jid,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s2_qualify",
      not(job.s2CiOk),
      val sha = job.headSha
      val meta = commits.get(sha)
      if (ciCache.keys().contains(sha)) {
        val cached = ciCache.get(sha)
        if (cached == "pass") {
          all {
            ciCache' = ciCache,
            integratingJobId' = integratingJobId,
            jobs' = jobs.put(jid, { ...job, s2CiOk: true }),
          }
        } else if (job.rounds < MAX_ROUNDS) {
          all {
            ciCache' = ciCache,
            integratingJobId' = 0,
            jobs' = jobs.put(jid, { ...job, status: "s1_repair", rounds: job.rounds + 1 }),
          }
        } else {
          all {
            ciCache' = ciCache,
            integratingJobId' = 0,
            jobs' = jobs.put(jid, { ...job, status: "failed" }),
          }
        }
      } else if (not(infraHealthy)) {
        if (job.transientRetries < MAX_TRANSIENT_RETRIES) {
          all {
            ciCache' = ciCache,
            integratingJobId' = integratingJobId,
            jobs' = jobs.put(jid, { ...job, transientRetries: job.transientRetries + 1 }),
          }
        } else {
          all {
            ciCache' = ciCache,
            integratingJobId' = 0,
            jobs' = jobs.put(jid, { ...job, status: "failed" }),
          }
        }
      } else if (meta.hasCodeBug) {
        val nextStatus = if (job.rounds < MAX_ROUNDS) "s1_repair" else "failed"
        val nextRounds = if (job.rounds < MAX_ROUNDS) job.rounds + 1 else job.rounds
        all {
          ciCache' = ciCache.put(sha, "det_fail"),
          integratingJobId' = 0,
          jobs' = jobs.put(jid, { ...job, status: nextStatus, rounds: nextRounds }),
        }
      } else {
        all {
          ciCache' = ciCache.put(sha, "pass"),
          integratingJobId' = integratingJobId,
          jobs' = jobs.put(jid, { ...job, s2CiOk: true }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 10. If origin/main moved concurrently while a job was in Stage-2 qualify,
  //     fast-forward is refused and the job re-rebases (up to MAX_ROUNDS) or blocks.
  action stage2HandleMovedMain(jid: int): bool = all {
    integratingJobId == jid,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s2_qualify",
      job.baseSha != mainHead,
      if (job.rounds < MAX_ROUNDS) {
        all {
          integratingJobId' = integratingJobId,
          jobs' = jobs.put(jid, {
            ...job,
            status: "s2_rebase",
            rounds: job.rounds + 1,
            s2ReviewOk: false,
            s2CiOk: false,
          }),
        }
      } else {
        all {
          integratingJobId' = 0,
          jobs' = jobs.put(jid, { ...job, status: "blocked" }),
        }
      },
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 11. Stage-2 atomic fast-forward merge onto origin/main.
  //     Requires exact headSha to have passed BOTH review and ci-gate, still sit
  //     directly on mainHead, and not be cancelled.
  action stage2FastForwardMerge(jid: int): bool = all {
    integratingJobId == jid,
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      job.status == "s2_qualify",
      job.baseSha == mainHead,
      commits.get(job.headSha).parent == mainHead,
      job.s2ReviewOk,
      job.s2CiOk,
      not(job.wasCancelled),
      mainHead' = job.headSha,
      mainHistory' = mainHistory.append(job.headSha),
      integratingJobId' = 0,
      jobs' = jobs.put(jid, {
        ...job,
        status: "merged",
        mergedSha: job.headSha,
      }),
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 12. Cancel any non-terminal job. Immediately releases Stage-2 lock if held.
  action cancelJob(jid: int): bool = all {
    jobs.keys().contains(jid),
    val job = jobs.get(jid)
    all {
      not(isTerminal(job.status)),
      jobs' = jobs.put(jid, { ...job, status: "cancelled", wasCancelled: true }),
      integratingJobId' = if (integratingJobId == jid) 0 else integratingJobId,
      mainHead' = mainHead,
      mainHistory' = mainHistory,
      nextSha' = nextSha,
      commits' = commits,
      nextJobId' = nextJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
      externalPushes' = externalPushes,
    }
  }

  // 13. Concurrent external push advances origin/main outside land-gate.
  action externalMainAdvance: bool = all {
    externalPushes < MAX_EXTERNAL_PUSHES,
    val extSha = nextSha
    val extCommit: CommitMeta = {
      sha: extSha,
      parent: mainHead,
      jobId: 0,
      hasCodeBug: false,
      reviewClean: true,
    }
    all {
      mainHead' = extSha,
      mainHistory' = mainHistory.append(extSha),
      nextSha' = nextSha + 1,
      commits' = commits.put(extSha, extCommit),
      externalPushes' = externalPushes + 1,
      nextJobId' = nextJobId,
      jobs' = jobs,
      integratingJobId' = integratingJobId,
      ciCache' = ciCache,
      reviewPassedShas' = reviewPassedShas,
      infraHealthy' = infraHealthy,
    }
  }

  // 14. Transient infra/credential health toggle.
  action toggleInfra: bool = all {
    infraHealthy' = not(infraHealthy),
    mainHead' = mainHead,
    mainHistory' = mainHistory,
    nextSha' = nextSha,
    commits' = commits,
    nextJobId' = nextJobId,
    jobs' = jobs,
    integratingJobId' = integratingJobId,
    ciCache' = ciCache,
    reviewPassedShas' = reviewPassedShas,
    externalPushes' = externalPushes,
  }

  // ---------------------------------------------------------------------------
  // Next-state relation
  // ---------------------------------------------------------------------------
  action step = any {
    nondet bid = BRANCHES.oneOf()
    nondet bug = Set(true, false).oneOf()
    nondet clean = Set(true, false).oneOf()
    submitJob(bid, bug, clean),

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      startStage1(jid),
    },

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      stage1Review(jid),
    },

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      stage1CiGate(jid),
    },

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      nondet bug = Set(true, false).oneOf()
      nondet clean = Set(true, false).oneOf()
      repairCommit(jid, bug, clean),
    },

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      acquireStage2(jid),
    },

    all {
      integratingJobId != 0,
      nondet ok = Set(true, false).oneOf()
      nondet bug = Set(true, false).oneOf()
      nondet clean = Set(true, false).oneOf()
      stage2Rebase(integratingJobId, ok, bug, clean),
    },

    all {
      integratingJobId != 0,
      stage2Review(integratingJobId),
    },

    all {
      integratingJobId != 0,
      stage2CiGate(integratingJobId),
    },

    all {
      integratingJobId != 0,
      stage2HandleMovedMain(integratingJobId),
    },

    all {
      integratingJobId != 0,
      stage2FastForwardMerge(integratingJobId),
    },

    all {
      jobs.keys().size() > 0,
      nondet jid = jobs.keys().oneOf()
      cancelJob(jid),
    },

    externalMainAdvance,
    toggleInfra,
  }

  // ---------------------------------------------------------------------------
  // Formal invariants
  // ---------------------------------------------------------------------------

  // Invariant 1: origin/main only ever fast-forwards to commits that passed BOTH
  // code review (0 blocking) AND ci-gate on that exact rebased SHA.
  val onlyQualifiedHeadMerges: bool = and {
    listLast(mainHistory) == mainHead,
    // Every land-gate merged commit in mainHistory passed review AND ci-gate on that exact SHA
    mainHistory.indices().forall(idx => {
      val sha = mainHistory[idx]
      val meta = commits.get(sha)
      val parentMatches =
        if (idx == 0) meta.parent == 0
        else meta.parent == mainHistory[idx - 1]
      val landGateQualified =
        if (meta.jobId == 0) {
          true
        } else {
          and {
            reviewPassedShas.contains(sha),
            ciCache.keys().contains(sha),
            ciCache.get(sha) == "pass",
            not(meta.hasCodeBug),
            meta.reviewClean,
            jobs.keys().contains(meta.jobId),
            jobs.get(meta.jobId).status == "merged",
            jobs.get(meta.jobId).mergedSha == sha,
          }
        }
      parentMatches and landGateQualified
    }),
  }

  // Invariant 2: A transient infra/credential failure is NEVER permanently cached
  // as a deterministic SHA failure in ciCache (preventing SHA cache poisoning).
  val noTransientCachePoisoning: bool =
    ciCache.keys().forall(sha => {
      val cached = ciCache.get(sha)
      val meta = commits.get(sha)
      and {
        VALID_CACHE_VALUES.contains(cached),
        (cached == "det_fail") implies meta.hasCodeBug,
        (cached == "pass") implies not(meta.hasCodeBug),
      }
    })

  // Invariant 3: No deadlock or stuck Stage-2 integration job:
  //   - Single-writer Stage-2 mutual exclusion (lock holder matches active Stage-2 job)
  //   - Terminal jobs never retain the Stage-2 lock
  //   - Every job's repair rounds and transient retries are strictly bounded
  //   - At most one active (non-terminal) job exists per branch
  val noStuckIntegratingJob: bool = {
    val s2Jobs = jobs.keys().filter(jid => isInStage2(jobs.get(jid).status))
    and {
      s2Jobs.size() <= 1,
      (integratingJobId == 0) implies (s2Jobs.size() == 0),
      (integratingJobId != 0) implies (
        jobs.keys().contains(integratingJobId)
        and s2Jobs == Set(integratingJobId)
        and not(isTerminal(jobs.get(integratingJobId).status))
      ),
      jobs.keys().forall(jid => {
        val j = jobs.get(jid)
        and {
          j.rounds >= 0 and j.rounds <= MAX_ROUNDS,
          j.transientRetries >= 0 and j.transientRetries <= MAX_TRANSIENT_RETRIES,
          (j.status == "merged") implies (j.mergedSha != 0),
          (j.status != "merged") implies (j.mergedSha == 0),
        }
      }),
      BRANCHES.forall(bid =>
        jobs.keys().filter(jid =>
          jobs.get(jid).branchId == bid and not(isTerminal(jobs.get(jid).status))
        ).size() <= 1
      ),
    }
  }

  // Invariant 4: A job cancelled before Stage-2 fast-forward stays cancelled
  // and NEVER mutates origin/main.
  val cancelledJobNeverMerges: bool =
    jobs.keys().forall(jid => {
      val j = jobs.get(jid)
      j.wasCancelled implies and {
        j.status == "cancelled",
        j.mergedSha == 0,
        integratingJobId != jid,
        not(mainHistory.foldl(false, (hit, sha) => hit or commits.get(sha).jobId == jid)),
      }
    })

  val allInvariants: bool = and {
    onlyQualifiedHeadMerges,
    noTransientCachePoisoning,
    noStuckIntegratingJob,
    cancelledJobNeverMerges,
  }

  // ---------------------------------------------------------------------------
  // Executable scenario tests (verified via `quint test`)
  // ---------------------------------------------------------------------------

  // Scenario 1 (1a2c192a regression): Clean commit hits transient infra/credential
  // failure; ciCache is NOT poisoned; once infra recovers, same SHA passes & merges.
  run transientInfraDoesNotPoisonCacheTest = {
    init
      .then(submitJob(1, false, true))       // job 1, sha=2 (clean code + clean review)
      .then(startStage1(1))
      .then(toggleInfra)                     // infra outage / credential error!
      .then(stage1CiGate(1))                 // transient_err -> must NOT poison ciCache
      .then(all {
        assert(allInvariants),
        assert(not(ciCache.keys().contains(2))),
        assert(jobs.get(1).transientRetries == 1),
        toggleInfra,                         // infra recovers
      })
      .then(stage1CiGate(1))                 // same sha=2 now passes and caches "pass"
      .then(stage1Review(1))
      .then(acquireStage2(1))
      .then(stage2Rebase(1, true, false, true))
      .then(stage2FastForwardMerge(1))
      .then(all {
        assert(allInvariants),
        assert(mainHead == 2),
        assert(jobs.get(1).status == "merged"),
        assert(ciCache.get(2) == "pass"),
        init,
      })
  }

  // Scenario 2: Concurrent trunk submissions, moving origin/main forcing Stage-2
  // rebase & re-qualification on a fresh SHA, cancellation releasing Stage-2 lock,
  // and force-resubmit after terminal cancellation.
  run concurrentRebaseCancelAndResubmitTest = {
    init
      .then(submitJob(1, false, true))          // job 1 on branch 1, sha=2, base=1
      .then(submitJob(2, false, true))          // job 2 on branch 2, sha=3, base=1
      .then(startStage1(1))
      .then(startStage1(2))
      .then(stage1Review(1))
      .then(stage1CiGate(1))
      .then(stage1Review(2))
      .then(stage1CiGate(2))
      // Job 1 acquires Stage-2, fast-forwards main 1 -> 2
      .then(acquireStage2(1))
      .then(stage2Rebase(1, true, false, true))
      .then(stage2FastForwardMerge(1))
      // Job 2 acquires Stage-2 on stale base=1, rebases onto main=2 -> fresh sha=4
      .then(acquireStage2(2))
      .then(stage2Rebase(2, true, false, true))
      // Cancel job 2 BEFORE fast-forward: lock must release, main stays at 2!
      .then(cancelJob(2))
      .then(all {
        assert(allInvariants),
        assert(integratingJobId == 0),
        assert(mainHead == 2),
        assert(jobs.get(2).status == "cancelled"),
        // Force-resubmit branch 2 now that job 2 is terminal -> job 3, sha=5, base=2
        submitJob(2, false, true),
      })
      .then(startStage1(3))
      .then(stage1Review(3))
      .then(stage1CiGate(3))
      .then(acquireStage2(3))
      .then(stage2Rebase(3, true, false, true))
      .then(stage2FastForwardMerge(3))
      .then(all {
        assert(allInvariants),
        assert(mainHead == 5),
        assert(jobs.get(3).status == "merged"),
        assert(jobs.get(2).mergedSha == 0),
        init,
      })
  }
}
