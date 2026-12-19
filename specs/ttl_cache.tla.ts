const TTL_MS = 1;
const MAX_ENTRIES = 2;

type Key = "k1" | "k2" | "k3";

interface CacheEntry {
  at: number;
  reqId: number;
}

interface PendingLoad {
  key: Key;
  reqId: number;
}

let now = 0;
let nextReqId = 1;
let entryKeys: Key[] = [];
let entryMeta: Record<string, CacheEntry> = {};
let pending: PendingLoad[] = [];

function sweepExpired(at: number): void {
  const kept: Key[] = [];
  const nextMeta: Record<string, CacheEntry> = {};
  for (const k of entryKeys) {
    const meta = entryMeta[k];
    if (meta && at - meta.at <= TTL_MS) {
      kept.push(k);
      nextMeta[k] = meta;
    }
  }
  entryKeys = kept;
  entryMeta = nextMeta;
}

export const tick = (): void => {
  if (now >= 2) return;
  now += 1;
};

export const request = (key: Key, force: boolean): void => {
  if (nextReqId > 3) return;
  const at = now;
  sweepExpired(at);
  if (!force && entryMeta[key] !== undefined) return;
  const reqId = nextReqId;
  nextReqId += 1;
  entryKeys = [...entryKeys.filter((k) => k !== key), key];
  entryMeta = { ...entryMeta, [key]: { at, reqId } };
  pending = [...pending, { key, reqId }];
  if (entryKeys.length > MAX_ENTRIES) {
    const oldest = entryKeys[0];
    if (oldest !== undefined) {
      entryKeys = entryKeys.slice(1);
      const nextMeta = { ...entryMeta };
      delete nextMeta[oldest];
      entryMeta = nextMeta;
    }
  }
};

export const settleSuccess = (idx: 0 | 1): void => {
  if (idx >= pending.length) return;
  pending = pending.filter((_, i) => i !== idx);
};

export const settleReject = (idx: 0 | 1): void => {
  if (idx >= pending.length) return;
  const item = pending[idx];
  if (item === undefined) return;
  pending = pending.filter((_, i) => i !== idx);
  if (entryMeta[item.key]?.reqId === item.reqId) {
    entryKeys = entryKeys.filter((k) => k !== item.key);
    const nextMeta = { ...entryMeta };
    delete nextMeta[item.key];
    entryMeta = nextMeta;
  }
};

export const boundedSize = (): boolean => entryKeys.length <= MAX_ENTRIES;

export const oldestTimestampFirst = (): boolean => {
  for (let i = 1; i < entryKeys.length; i += 1) {
    const prevKey = entryKeys[i - 1];
    const currKey = entryKeys[i];
    const prev = prevKey !== undefined ? entryMeta[prevKey] : undefined;
    const curr = currKey !== undefined ? entryMeta[currKey] : undefined;
    if (prev && curr && prev.at > curr.at) return false;
  }
  return true;
};

export const coherentIndex = (): boolean =>
  entryKeys.length === Object.keys(entryMeta).length;
