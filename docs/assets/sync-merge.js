/**
 * Field-Level LWW (Last-Write-Wins) CRDT Merge Engine for TOEIC Study Hub
 * -----------------------------------------------------------------------
 * Guarantees conflict-free multi-device sync:
 *  - Concurrent edits on different words / tasks / quizzes / mistakes merge losslessly.
 *  - Explicit deletions (unchecking a mastered word, clearing a mistake, resetting a quiz)
 *    carry tombstone timestamps in `fieldTs` so old devices cannot resurrect deleted items.
 *  - 100% backwards-compatible with v1 cloud states that have no `fieldTs` map.
 */
(function (root) {
  function defaultState(defaultName) {
    return {
      updatedAt: 0,
      lastClientId: "",
      fieldTs: {},
      profile: {
        displayName: defaultName || "游客",
        targetScore: "730–800",
      },
      masteredWords: {},
      hardWords: {},
      checkedTasks: {},
      quizAnswers: {},
      mistakeReviews: {},
      personalMistakes: {},
    };
  }

  function normalizeState(raw, fallbackName) {
    const base = defaultState(fallbackName || "游客");
    if (!raw || typeof raw !== "object") return base;
    return {
      updatedAt: Number(raw.updatedAt) || 0,
      lastClientId: typeof raw.lastClientId === "string" ? raw.lastClientId : "",
      fieldTs: raw.fieldTs && typeof raw.fieldTs === "object" ? { ...raw.fieldTs } : {},
      profile: {
        displayName: (raw.profile && raw.profile.displayName) || fallbackName || "游客",
        targetScore: (raw.profile && raw.profile.targetScore) || "730–800",
      },
      masteredWords: raw.masteredWords && typeof raw.masteredWords === "object" ? { ...raw.masteredWords } : {},
      hardWords: raw.hardWords && typeof raw.hardWords === "object" ? { ...raw.hardWords } : {},
      checkedTasks: raw.checkedTasks && typeof raw.checkedTasks === "object" ? { ...raw.checkedTasks } : {},
      quizAnswers: raw.quizAnswers && typeof raw.quizAnswers === "object" ? { ...raw.quizAnswers } : {},
      mistakeReviews: cloneNested(raw.mistakeReviews),
      personalMistakes: clonePersonalMistakes(raw.personalMistakes),
    };
  }

  function cloneNested(obj) {
    const out = {};
    if (!obj || typeof obj !== "object") return out;
    for (const k of Object.keys(obj)) {
      if (obj[k] && typeof obj[k] === "object") out[k] = { ...obj[k] };
    }
    return out;
  }

  function clonePersonalMistakes(obj) {
    const out = {};
    if (!obj || typeof obj !== "object") return out;
    for (const k of Object.keys(obj)) {
      const m = obj[k];
      if (m && typeof m === "object") {
        out[k] = { ...m, reviews: m.reviews && typeof m.reviews === "object" ? { ...m.reviews } : {} };
      }
    }
    return out;
  }

  function getTs(state, tsKey, presentInMap) {
    const explicit = state.fieldTs && Number(state.fieldTs[tsKey]);
    if (explicit > 0) return explicit;
    return presentInMap ? Number(state.updatedAt) || 1 : 0;
  }

  function collectPrefixKeys(localMap, remoteMap, localTs, remoteTs, prefix) {
    const set = new Set();
    for (const k of Object.keys(localMap || {})) set.add(k);
    for (const k of Object.keys(remoteMap || {})) set.add(k);
    for (const tk of Object.keys(localTs || {})) {
      if (tk.startsWith(prefix)) set.add(tk.slice(prefix.length));
    }
    for (const tk of Object.keys(remoteTs || {})) {
      if (tk.startsWith(prefix)) set.add(tk.slice(prefix.length));
    }
    return set;
  }

  function mergeFlatMap(local, remote, mapName, prefix, mergedFieldTs) {
    const lMap = local[mapName] || {};
    const rMap = remote[mapName] || {};
    const keys = collectPrefixKeys(lMap, rMap, local.fieldTs, remote.fieldTs, prefix);
    const out = {};

    for (const k of keys) {
      const tsKey = prefix + k;
      const lPresent = Object.prototype.hasOwnProperty.call(lMap, k);
      const rPresent = Object.prototype.hasOwnProperty.call(rMap, k);
      const lTs = getTs(local, tsKey, lPresent);
      const rTs = getTs(remote, tsKey, rPresent);

      if (rTs > lTs) {
        if (rPresent) out[k] = rMap[k];
        if (rTs > 0) mergedFieldTs[tsKey] = rTs;
      } else {
        if (lPresent) out[k] = lMap[k];
        if (lTs > 0) mergedFieldTs[tsKey] = lTs;
      }
    }
    return out;
  }

  function mergeMistakeReviews(local, remote, mergedFieldTs) {
    const prefix = "mr:";
    const lMap = local.mistakeReviews || {};
    const rMap = remote.mistakeReviews || {};
    const pairs = new Set();

    for (const mid of Object.keys(lMap)) {
      for (const step of Object.keys(lMap[mid] || {})) pairs.add(`${mid}|${step}`);
    }
    for (const mid of Object.keys(rMap)) {
      for (const step of Object.keys(rMap[mid] || {})) pairs.add(`${mid}|${step}`);
    }
    for (const tk of Object.keys(local.fieldTs || {})) {
      if (tk.startsWith(prefix)) pairs.add(tk.slice(prefix.length));
    }
    for (const tk of Object.keys(remote.fieldTs || {})) {
      if (tk.startsWith(prefix)) pairs.add(tk.slice(prefix.length));
    }

    const out = {};
    for (const pair of pairs) {
      const idx = pair.lastIndexOf("|");
      if (idx <= 0) continue;
      const mid = pair.slice(0, idx);
      const step = pair.slice(idx + 1);
      const tsKey = prefix + pair;
      const lPresent = Boolean(lMap[mid] && Object.prototype.hasOwnProperty.call(lMap[mid], step));
      const rPresent = Boolean(rMap[mid] && Object.prototype.hasOwnProperty.call(rMap[mid], step));
      const lTs = getTs(local, tsKey, lPresent);
      const rTs = getTs(remote, tsKey, rPresent);

      const useRemote = rTs > lTs;
      const winnerPresent = useRemote ? rPresent : lPresent;
      const winnerVal = useRemote ? (rPresent ? rMap[mid][step] : undefined) : (lPresent ? lMap[mid][step] : undefined);
      const winnerTs = useRemote ? rTs : lTs;

      if (winnerPresent && winnerVal) {
        out[mid] = out[mid] || {};
        out[mid][step] = true;
      }
      if (winnerTs > 0) mergedFieldTs[tsKey] = winnerTs;
    }
    return out;
  }

  function mergePersonalMistakes(local, remote, mergedFieldTs) {
    const prefix = "pm:";
    const rPrefix = "pmr:";
    const lMap = local.personalMistakes || {};
    const rMap = remote.personalMistakes || {};
    const keys = collectPrefixKeys(lMap, rMap, local.fieldTs, remote.fieldTs, prefix);
    const out = {};

    for (const k of keys) {
      const tsKey = prefix + k;
      const lPresent = Object.prototype.hasOwnProperty.call(lMap, k);
      const rPresent = Object.prototype.hasOwnProperty.call(rMap, k);
      const lTs = getTs(local, tsKey, lPresent);
      const rTs = getTs(remote, tsKey, rPresent);

      let chosen = null;
      if (rTs > lTs) {
        if (rPresent) chosen = { ...rMap[k], reviews: {} };
        if (rTs > 0) mergedFieldTs[tsKey] = rTs;
      } else {
        if (lPresent) chosen = { ...lMap[k], reviews: {} };
        if (lTs > 0) mergedFieldTs[tsKey] = lTs;
      }

      if (chosen) {
        // Merge inner D+1/D+3/D+7 reviews per mistake independently
        const steps = new Set(["D+1", "D+3", "D+7"]);
        const lRev = (lPresent && lMap[k].reviews) || {};
        const rRev = (rPresent && rMap[k].reviews) || {};
        for (const s of Object.keys(lRev)) steps.add(s);
        for (const s of Object.keys(rRev)) steps.add(s);

        for (const step of steps) {
          const rTsKey = `${rPrefix}${k}|${step}`;
          const lp = Object.prototype.hasOwnProperty.call(lRev, step);
          const rp = Object.prototype.hasOwnProperty.call(rRev, step);
          const lt = getTs(local, rTsKey, lp);
          const rt = getTs(remote, rTsKey, rp);
          const useR = rt > lt;
          const val = useR ? rRev[step] : lRev[step];
          const wTs = useR ? rt : lt;
          if (val) chosen.reviews[step] = true;
          if (wTs > 0) mergedFieldTs[rTsKey] = wTs;
        }
        out[k] = chosen;
      }
    }
    return out;
  }

  /**
   * Merge two normalized states losslessly at field granularity.
   * Returns { merged, localChanged, remoteBehind }
   */
  function mergeStudyStates(localRaw, remoteRaw, fallbackName) {
    const local = normalizeState(localRaw, fallbackName);
    const remote = normalizeState(remoteRaw, fallbackName);
    const mergedFieldTs = {};

    // Profile fields
    const profile = { ...local.profile };
    for (const pf of ["displayName", "targetScore"]) {
      const tsKey = `p:${pf}`;
      const lDefault = pf === "displayName" ? fallbackName || "游客" : "730–800";
      const lPresent = local.profile[pf] && local.profile[pf] !== lDefault;
      const rPresent = remote.profile[pf] && remote.profile[pf] !== lDefault;
      const lTs = getTs(local, tsKey, lPresent);
      const rTs = getTs(remote, tsKey, rPresent);
      if (rTs > lTs) {
        profile[pf] = remote.profile[pf];
        if (rTs > 0) mergedFieldTs[tsKey] = rTs;
      } else {
        profile[pf] = local.profile[pf];
        if (lTs > 0) mergedFieldTs[tsKey] = lTs;
      }
    }

    const merged = {
      updatedAt: Math.max(local.updatedAt, remote.updatedAt),
      lastClientId: local.updatedAt >= remote.updatedAt ? local.lastClientId : remote.lastClientId,
      fieldTs: mergedFieldTs,
      profile,
      masteredWords: mergeFlatMap(local, remote, "masteredWords", "m:", mergedFieldTs),
      hardWords: mergeFlatMap(local, remote, "hardWords", "h:", mergedFieldTs),
      checkedTasks: mergeFlatMap(local, remote, "checkedTasks", "t:", mergedFieldTs),
      quizAnswers: mergeFlatMap(local, remote, "quizAnswers", "q:", mergedFieldTs),
      mistakeReviews: mergeMistakeReviews(local, remote, mergedFieldTs),
      personalMistakes: mergePersonalMistakes(local, remote, mergedFieldTs),
    };

    const sig = (s) =>
      JSON.stringify({
        profile: s.profile,
        masteredWords: s.masteredWords,
        hardWords: s.hardWords,
        checkedTasks: s.checkedTasks,
        quizAnswers: s.quizAnswers,
        mistakeReviews: s.mistakeReviews,
        personalMistakes: s.personalMistakes,
      });

    const mergedSig = sig(merged);
    const localChanged = mergedSig !== sig(local);
    const remoteBehind = mergedSig !== sig(remote);

    return { merged, localChanged, remoteBehind };
  }

  const api = { defaultState, normalizeState, mergeStudyStates };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ToeicSyncMerge = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
