// AUTO-SYNCED from https://github.com/adam-jackson-cf/gitleaks-ts
// Source commit: 1125d32 | Source SHA-256: 31d4a829d02cdcddc20544f14246fdd66d5ae58a7f80d13c2f294a434c0efadb
// Upstream rules: Gitleaks v8.30.1 (MIT License, Copyright (c) 2019 Zachary Rice)
// Regenerate with: bun checks/sync_gitleaks.ts
// @adam-jackson-cf/gitleaks-ts — zero-dependency Node >=18 ESM bundle
// src/aho-corasick.ts
function makeNode() {
  return { next: new Map, fail: 0, outputs: [] };
}

class AhoCorasick {
  nodes;
  patternCount;
  constructor(patterns) {
    this.nodes = [makeNode()];
    this.patternCount = patterns.length;
    for (let id = 0;id < patterns.length; id += 1) {
      const pattern = patterns[id];
      if (!pattern)
        continue;
      let state = 0;
      for (let i = 0;i < pattern.length; i += 1) {
        const ch = pattern.charCodeAt(i);
        const existing = this.nodes[state].next.get(ch);
        if (existing !== undefined) {
          state = existing;
        } else {
          const nextState = this.nodes.length;
          this.nodes.push(makeNode());
          this.nodes[state].next.set(ch, nextState);
          state = nextState;
        }
      }
      this.nodes[state].outputs.push(id);
    }
    const queue = [];
    for (const child of this.nodes[0].next.values()) {
      this.nodes[child].fail = 0;
      queue.push(child);
    }
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head];
      head += 1;
      const currNode = this.nodes[curr];
      for (const [ch, child] of currNode.next.entries()) {
        queue.push(child);
        let fallback = currNode.fail;
        while (fallback !== 0 && !this.nodes[fallback].next.has(ch)) {
          fallback = this.nodes[fallback].fail;
        }
        const failTarget = this.nodes[fallback].next.get(ch) ?? 0;
        const childNode = this.nodes[child];
        childNode.fail = failTarget;
        const failOutputs = this.nodes[failTarget].outputs;
        if (failOutputs.length > 0) {
          for (let i = 0;i < failOutputs.length; i += 1) {
            childNode.outputs.push(failOutputs[i]);
          }
        }
      }
    }
  }
  matchAllUnique(text) {
    const matched = new Set;
    if (this.patternCount === 0 || text.length === 0)
      return matched;
    let state = 0;
    for (let i = 0;i < text.length; i += 1) {
      const ch = text.charCodeAt(i);
      while (state !== 0 && !this.nodes[state].next.has(ch)) {
        state = this.nodes[state].fail;
      }
      state = this.nodes[state].next.get(ch) ?? 0;
      const outputs = this.nodes[state].outputs;
      for (let j = 0;j < outputs.length; j += 1) {
        matched.add(outputs[j]);
      }
    }
    return matched;
  }
  containsAny(text) {
    if (this.patternCount === 0 || text.length === 0)
      return false;
    let state = 0;
    for (let i = 0;i < text.length; i += 1) {
      const ch = text.charCodeAt(i);
      while (state !== 0 && !this.nodes[state].next.has(ch)) {
        state = this.nodes[state].fail;
      }
      state = this.nodes[state].next.get(ch) ?? 0;
      if (this.nodes[state].outputs.length > 0)
        return true;
    }
    return false;
  }
}
// src/decode.ts
var BASE64_CANDIDATE_RE = /(?<![A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{24,4096}={0,2})(?![A-Za-z0-9+/_=-])/g;
var PERCENT_CANDIDATE_RE = /(?:[^\s"'`]*%[0-9A-Fa-f]{2}[^\s"'`]*)/g;
var BASE64_CHAR_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function isMostlyPrintableUtf8(bytes) {
  if (bytes.length < 8)
    return false;
  let printable = 0;
  for (let i = 0;i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0)
      return false;
    if (b >= 32 && b <= 126 || b === 9 || b === 10 || b === 13) {
      printable += 1;
    }
  }
  return printable / bytes.length >= 0.92;
}
function decodeBase64Bytes(raw) {
  const std = raw.replaceAll("-", "+").replaceAll("_", "/");
  const mod = std.length % 4;
  if (mod === 1)
    return null;
  const padded = mod === 0 ? std : std + "=".repeat(4 - mod);
  const outLen = Math.floor(padded.length * 3 / 4) - (padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0);
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0;i < padded.length; i += 4) {
    const c0 = BASE64_CHAR_TABLE.indexOf(padded[i]);
    const c1 = BASE64_CHAR_TABLE.indexOf(padded[i + 1]);
    const c2 = padded[i + 2] === "=" ? 0 : BASE64_CHAR_TABLE.indexOf(padded[i + 2]);
    const c3 = padded[i + 3] === "=" ? 0 : BASE64_CHAR_TABLE.indexOf(padded[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0)
      return null;
    const triple = c0 << 18 | c1 << 12 | c2 << 6 | c3;
    if (outIdx < outLen)
      out[outIdx++] = triple >> 16 & 255;
    if (outIdx < outLen)
      out[outIdx++] = triple >> 8 & 255;
    if (outIdx < outLen)
      out[outIdx++] = triple & 255;
  }
  return out;
}
function tryDecodeBase64(token) {
  if (/^[0-9a-fA-F]+$/.test(token))
    return null;
  if (!/[A-Z]/.test(token) || !/[a-z]/.test(token))
    return null;
  const bytes = decodeBase64Bytes(token);
  if (!bytes || !isMostlyPrintableUtf8(bytes))
    return null;
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (decoded.trim().length < 8 || decoded === token)
      return null;
    return decoded;
  } catch {
    return null;
  }
}
function tryDecodePercent(raw) {
  if (!raw.includes("%"))
    return null;
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded === raw || decoded.length < 8)
      return null;
    return decoded;
  } catch {
    return null;
  }
}
function extractDecodedSegments(text, maxSegments = 64) {
  if (text.length < 16)
    return [];
  const out = [];
  BASE64_CANDIDATE_RE.lastIndex = 0;
  let m;
  while (out.length < maxSegments && (m = BASE64_CANDIDATE_RE.exec(text)) !== null) {
    const token = m[1];
    const decoded = tryDecodeBase64(token);
    if (decoded !== null) {
      out.push({
        kind: "base64",
        decoded,
        origStart: m.index,
        origEnd: m.index + token.length
      });
    }
  }
  PERCENT_CANDIDATE_RE.lastIndex = 0;
  while (out.length < maxSegments && (m = PERCENT_CANDIDATE_RE.exec(text)) !== null) {
    const raw = m[0];
    if (raw.length > 4096)
      continue;
    const decoded = tryDecodePercent(raw);
    if (decoded !== null) {
      out.push({
        kind: "percent",
        decoded,
        origStart: m.index,
        origEnd: m.index + raw.length
      });
    }
  }
  return out;
}
// src/allowlist.ts
function prepareAllowlists(raw, adapter) {
  if (!raw || raw.length === 0)
    return [];
  return raw.map((item) => ({
    condition: item.condition === "AND" ? "AND" : "OR",
    regexTarget: item.regexTarget ?? "secret",
    paths: (item.paths ?? []).map((p) => adapter.compile(p.source, p.flags)),
    regexes: (item.regexes ?? []).map((r) => adapter.compile(r.source, r.flags)),
    stopwordTrie: item.stopwords && item.stopwords.length > 0 ? new AhoCorasick(item.stopwords) : null
  }));
}
function anyMatch(regexes, value) {
  for (let i = 0;i < regexes.length; i += 1) {
    if (regexes[i].test(value))
      return true;
  }
  return false;
}
function isPathAllowed(filePath, allowlists) {
  if (!filePath || allowlists.length === 0)
    return false;
  for (let i = 0;i < allowlists.length; i += 1) {
    const al = allowlists[i];
    if (al.paths.length === 0)
      continue;
    const hasContentChecks = al.regexes.length > 0 || al.stopwordTrie !== null;
    if (al.condition === "AND" && hasContentChecks)
      continue;
    if (anyMatch(al.paths, filePath))
      return true;
  }
  return false;
}
function isFindingAllowed(input, allowlists) {
  if (allowlists.length === 0)
    return false;
  let lowerSecret = null;
  for (let i = 0;i < allowlists.length; i += 1) {
    const al = allowlists[i];
    const checks = [];
    if (al.paths.length > 0) {
      checks.push(Boolean(input.filePath && anyMatch(al.paths, input.filePath)));
    }
    if (al.regexes.length > 0) {
      const target = al.regexTarget === "line" ? input.line : al.regexTarget === "match" ? input.match : input.secret;
      checks.push(anyMatch(al.regexes, target));
    }
    if (al.stopwordTrie !== null) {
      if (lowerSecret === null)
        lowerSecret = input.secret.toLowerCase();
      checks.push(al.stopwordTrie.containsAny(lowerSecret));
    }
    if (checks.length === 0)
      continue;
    if (al.condition === "AND") {
      if (checks.every(Boolean))
        return true;
    } else if (checks.some(Boolean)) {
      return true;
    }
  }
  return false;
}

// src/entropy.ts
function shannonEntropy(data) {
  if (data.length === 0)
    return 0;
  const counts = new Map;
  let total = 0;
  for (const ch of data) {
    const code = ch.codePointAt(0);
    counts.set(code, (counts.get(code) ?? 0) + 1);
    total += 1;
  }
  if (total === 0)
    return 0;
  let entropy = 0;
  for (const count of counts.values()) {
    const freq = count / total;
    entropy -= freq * Math.log2(freq);
  }
  return entropy;
}

// src/rules.generated.ts
var DEFAULT_CATALOG = {
  gitleaksVersion: "8.30.1",
  configSha256: "e163e53b9e7e8a8511e77271e2b323ed057759542a6d988258afe3a1fa329caf",
  globalAllowlists: [
    {
      paths: [
        {
          source: "gitleaks\\.toml",
          flags: ""
        },
        {
          source: "\\.(?:bmp|gif|jpe?g|png|svg|tiff?)$",
          flags: "i"
        },
        {
          source: "\\.(?:eot|[ot]tf|woff2?)$",
          flags: "i"
        },
        {
          source: "\\.(?:docx?|xlsx?|pdf|bin|socket|vsidx|v2|suo|wsuo|.dll|pdb|exe|gltf)$",
          flags: "i"
        },
        {
          source: "go\\.(?:mod|sum|work(?:\\.sum)?)$",
          flags: ""
        },
        {
          source: "(?:^|/)vendor/modules\\.txt$",
          flags: ""
        },
        {
          source: "(?:^|/)vendor/(?:github\\.com|golang\\.org/x|google\\.golang\\.org|gopkg\\.in|istio\\.io|k8s\\.io|sigs\\.k8s\\.io)(?:/.*)?$",
          flags: ""
        },
        {
          source: "(?:^|/)gradlew(?:\\.bat)?$",
          flags: ""
        },
        {
          source: "(?:^|/)gradle\\.lockfile$",
          flags: ""
        },
        {
          source: "(?:^|/)mvnw(?:\\.cmd)?$",
          flags: ""
        },
        {
          source: "(?:^|/)\\.mvn/wrapper/MavenWrapperDownloader\\.java$",
          flags: ""
        },
        {
          source: "(?:^|/)node_modules(?:/.*)?$",
          flags: ""
        },
        {
          source: "(?:^|/)(?:deno\\.lock|npm-shrinkwrap\\.json|package-lock\\.json|pnpm-lock\\.yaml|yarn\\.lock)$",
          flags: ""
        },
        {
          source: "(?:^|/)bower_components(?:/.*)?$",
          flags: ""
        },
        {
          source: "(?:^|/)(?:angular|bootstrap|jquery(?:-?ui)?|plotly|swagger-?ui)[a-zA-Z0-9.-]*(?:\\.min)?\\.js(?:\\.map)?$",
          flags: ""
        },
        {
          source: "(?:^|/)javascript\\.json$",
          flags: ""
        },
        {
          source: "(?:^|/)(?:Pipfile|poetry)\\.lock$",
          flags: ""
        },
        {
          source: "(?:^|/)(?:v?env|virtualenv)/lib(?:64)?(?:/.*)?$",
          flags: "i"
        },
        {
          source: "(?:^|/)(?:lib(?:64)?/python[23](?:\\.\\d{1,2})+|python/[23](?:\\.\\d{1,2})+/lib(?:64)?)(?:/.*)?$",
          flags: "i"
        },
        {
          source: "(?:^|/)[a-z0-9_.]+-[0-9.]+\\.dist-info(?:/.+)?$",
          flags: "i"
        },
        {
          source: "(?:^|/)vendor/(?:bundle|ruby)(?:/.*?)?$",
          flags: ""
        },
        {
          source: "\\.gem$",
          flags: ""
        },
        {
          source: "verification-metadata\\.xml",
          flags: ""
        },
        {
          source: "Database.refactorlog",
          flags: ""
        },
        {
          source: "(?:^|/)\\.git$",
          flags: ""
        }
      ],
      regexes: [
        {
          source: "^true|false|null$",
          flags: "i"
        },
        {
          source: "^(?:[aA]+|[bB]+|[cC]+|[dD]+|[eE]+|[fF]+|[gG]+|[hH]+|[iI]+|[jJ]+|[kK]+|[lL]+|[mM]+|[nN]+|[oO]+|[pP]+|[qQ]+|[rR]+|[sS]+|[tT]+|[uU]+|[vV]+|[wW]+|[xX]+|[yY]+|[zZ]+|\\*+|\\.+)$",
          flags: ""
        },
        {
          source: "^\\$(?:\\d+|{\\d+})$",
          flags: ""
        },
        {
          source: "^\\$(?:[A-Z_]+|[a-z_]+)$",
          flags: ""
        },
        {
          source: "^\\${(?:[A-Z_]+|[a-z_]+)}$",
          flags: ""
        },
        {
          source: "^\\{\\{[ \\t]*[\\w ().|]+[ \\t]*}}$",
          flags: ""
        },
        {
          source: `^\\$\\{\\{[ \\t]*(?:(?:env|github|secrets|vars)(?:\\.[A-Za-z]\\w+)+[\\w "'&./=|]*)[ \\t]*}}$`,
          flags: ""
        },
        {
          source: "^%(?:[A-Z_]+|[a-z_]+)%$",
          flags: ""
        },
        {
          source: "^%[+\\-# 0]?[bcdeEfFgGoOpqstTUvxX]$",
          flags: ""
        },
        {
          source: "^\\{\\d{0,2}}$",
          flags: ""
        },
        {
          source: "^@(?:[A-Z_]+|[a-z_]+)@$",
          flags: ""
        },
        {
          source: "^/Users/[a-zA-Z0-9]+/[\\w .-/]+$",
          flags: ""
        },
        {
          source: "^/(?:bin|etc|home|opt|tmp|usr|var)/[\\w ./-]+$",
          flags: ""
        }
      ],
      stopwords: [
        "014df517-39d1-4453-b7b3-9930c563627c",
        "abcdefghijklmnopqrstuvwxyz"
      ]
    }
  ],
  rules: [
    {
      id: "1password-secret-key",
      regex: {
        source: "\\bA3-[A-Z0-9]{6}-(?:(?:[A-Z0-9]{11})|(?:[A-Z0-9]{6}-[A-Z0-9]{5}))-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}\\b",
        flags: ""
      },
      entropy: 3.8,
      keywords: [
        "a3-"
      ]
    },
    {
      id: "1password-service-account-token",
      regex: {
        source: "ops_eyJ[a-zA-Z0-9+/]{250,}={0,3}",
        flags: ""
      },
      entropy: 4,
      keywords: [
        "ops_"
      ]
    },
    {
      id: "adafruit-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:adafruit)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9_-]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "adafruit"
      ]
    },
    {
      id: "adobe-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:adobe)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "adobe"
      ]
    },
    {
      id: "adobe-client-secret",
      regex: {
        source: `\\b(p8e-[a-zA-Z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "p8e-"
      ]
    },
    {
      id: "age-secret-key",
      regex: {
        source: "AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}",
        flags: ""
      },
      keywords: [
        "age-secret-key-1"
      ]
    },
    {
      id: "airtable-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:airtable)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{17})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "airtable"
      ]
    },
    {
      id: "airtable-personnal-access-token",
      regex: {
        source: "\\b(pat[A-Za-z0-9]{14}\\.[a-f0-9]{64})\\b",
        flags: ""
      },
      keywords: [
        "airtable"
      ]
    },
    {
      id: "algolia-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:algolia)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "algolia"
      ]
    },
    {
      id: "alibaba-access-key-id",
      regex: {
        source: `\\b(LTAI[a-zA-Z0-9]{20})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "ltai"
      ]
    },
    {
      id: "alibaba-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:alibaba)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{30})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "alibaba"
      ]
    },
    {
      id: "anthropic-admin-api-key",
      regex: {
        source: `\\b(sk-ant-admin01-[a-zA-Z0-9_\\-]{93}AA)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      keywords: [
        "sk-ant-admin01"
      ]
    },
    {
      id: "anthropic-api-key",
      regex: {
        source: `\\b(sk-ant-api03-[a-zA-Z0-9_\\-]{93}AA)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      keywords: [
        "sk-ant-api03"
      ]
    },
    {
      id: "artifactory-api-key",
      regex: {
        source: "\\bAKCp[A-Za-z0-9]{69}\\b",
        flags: ""
      },
      entropy: 4.5,
      keywords: [
        "akcp"
      ]
    },
    {
      id: "artifactory-reference-token",
      regex: {
        source: "\\bcmVmd[A-Za-z0-9]{59}\\b",
        flags: ""
      },
      entropy: 4.5,
      keywords: [
        "cmvmd"
      ]
    },
    {
      id: "asana-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:asana)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "asana"
      ]
    },
    {
      id: "asana-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:asana)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "asana"
      ]
    },
    {
      id: "atlassian-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:(?:ATLASSIAN|[Aa]tlassian)|(?:CONFLUENCE|[Cc]onfluence)|(?:JIRA|[Jj]ira))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-zA-Z0-9]{20}[a-fA-F0-9]{4})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)|\\b([aA][tT][aA][tT][tT]3[A-Za-za-zA-Z0-9_\\-=]{186})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)`,
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "atatt3",
        "atlassian",
        "confluence",
        "jira"
      ]
    },
    {
      id: "authress-service-client-access-key",
      regex: {
        source: `\\b((?:sc|ext|scauth|authress)_[a-zA-Z0-9]{5,30}\\.[a-zA-Z0-9]{4,6}\\.(?:acc)[_-][a-zA-Z0-9-]{10,32}\\.[a-zA-Z0-9+/_=-]{30,120})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "authress_",
        "ext_",
        "sc_",
        "scauth_"
      ]
    },
    {
      id: "aws-access-token",
      regex: {
        source: "\\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\\b",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "a3t",
        "abia",
        "acca",
        "akia",
        "asia"
      ],
      allowlists: [
        {
          regexes: [
            {
              source: ".+EXAMPLE$",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "aws-amazon-bedrock-api-key-long-lived",
      regex: {
        source: `\\b(ABSK[A-Za-z0-9+/]{109,269}={0,2})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "absk"
      ]
    },
    {
      id: "aws-amazon-bedrock-api-key-short-lived",
      regex: {
        source: "bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "bedrock-api-key-"
      ]
    },
    {
      id: "azure-ad-client-secret",
      regex: {
        source: `(?:^|[\\\\'"\\x60\\s>=:(,)])([a-zA-Z0-9_~.]{3}\\dQ~[a-zA-Z0-9_~.-]{31,34})(?:$|[\\\\'"\\x60\\s<),])`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "q~"
      ]
    },
    {
      id: "beamer-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:beamer)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(b_[a-z0-9=_\\-]{44})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "beamer"
      ]
    },
    {
      id: "bitbucket-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:bitbucket)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "bitbucket"
      ]
    },
    {
      id: "bitbucket-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:bitbucket)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "bitbucket"
      ]
    },
    {
      id: "bittrex-access-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:bittrex)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "bittrex"
      ]
    },
    {
      id: "bittrex-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:bittrex)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "bittrex"
      ]
    },
    {
      id: "cisco-meraki-api-key",
      regex: {
        source: `[\\w.-]{0,100}?(?:(?:(?:[Mm]eraki|MERAKI))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3})(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "meraki"
      ]
    },
    {
      id: "clickhouse-cloud-api-secret-key",
      regex: {
        source: "\\b(4b1d[A-Za-z0-9]{38})\\b",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "4b1d"
      ]
    },
    {
      id: "clojars-api-token",
      regex: {
        source: "CLOJARS_[a-z0-9]{60}",
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "clojars_"
      ]
    },
    {
      id: "cloudflare-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:cloudflare)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9_-]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "cloudflare"
      ]
    },
    {
      id: "cloudflare-global-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:cloudflare)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{37})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "cloudflare"
      ]
    },
    {
      id: "cloudflare-origin-ca-key",
      regex: {
        source: `\\b(v1\\.0-[a-f0-9]{24}-[a-f0-9]{146})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "cloudflare",
        "v1.0-"
      ]
    },
    {
      id: "codecov-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:codecov)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "codecov"
      ]
    },
    {
      id: "cohere-api-token",
      regex: {
        source: `[\\w.-]{0,100}?(?:(?:[cC][oO][hH][eE][rR][eE]|[cC][oO]_[aA][pP][iI]_[kK][eE][yY])(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3})(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-zA-Z0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "co_api_key",
        "cohere"
      ]
    },
    {
      id: "coinbase-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:coinbase)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9_-]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "coinbase"
      ]
    },
    {
      id: "confluent-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:confluent)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "confluent"
      ]
    },
    {
      id: "confluent-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:confluent)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "confluent"
      ]
    },
    {
      id: "contentful-delivery-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:contentful)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{43})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "contentful"
      ]
    },
    {
      id: "curl-auth-header",
      regex: {
        source: `\\bcurl\\b(?:[^\\r\\n]{0,512}(?:[\\r\\n]{1,2}[^\\r\\n]{0,512}){0,5})[ \\t\\n\\r](?:-H|--header)(?:=|[ \\t]{0,5})(?:"(?:[aA][uU][tT][hH][oO][rR][iI][zZ][aA][tT][iI][oO][nN]:[ \\t]{0,5}(?:[bB][aA][sS][iI][cC][ \\t]([a-zA-Z0-9+/]{8,}={0,3})|(?:[bB][eE][aA][rR][eE][rR]|(?:[aA][pP][iI]-)?[tT][oO][kK][eE][nN])[ \\t]([\\w=~@.+/-]{8,})|([\\w=~@.+/-]{8,}))|(?:(?:[xX]-(?:[a-zA-Z]+-)?)?(?:[aA][pP][iI]-?)?(?:[kK][eE][yY]|[tT][oO][kK][eE][nN])):[ \\t]{0,5}([\\w=~@.+/-]{8,}))"|'(?:[aA][uU][tT][hH][oO][rR][iI][zZ][aA][tT][iI][oO][nN]:[ \\t]{0,5}(?:[bB][aA][sS][iI][cC][ \\t]([a-zA-Z0-9+/]{8,}={0,3})|(?:[bB][eE][aA][rR][eE][rR]|(?:[aA][pP][iI]-)?[tT][oO][kK][eE][nN])[ \\t]([\\w=~@.+/-]{8,})|([\\w=~@.+/-]{8,}))|(?:(?:[xX]-(?:[a-zA-Z]+-)?)?(?:[aA][pP][iI]-?)?(?:[kK][eE][yY]|[tT][oO][kK][eE][nN])):[ \\t]{0,5}([\\w=~@.+/-]{8,}))')(?:\\B|\\s|$)`,
        flags: ""
      },
      entropy: 2.75,
      keywords: [
        "curl"
      ]
    },
    {
      id: "curl-auth-user",
      regex: {
        source: `\\bcurl\\b(?:[^\\r\\n]{0,512}(?:[\\r\\n]{1,2}[^\\r\\n]{0,512}){0,5})[ \\t\\n\\r](?:-u|--user)(?:=|[ \\t]{0,5})("(:[^"]{3,}|[^:"]{3,}:|[^:"]{3,}:[^"]{3,})"|'([^:']{3,}:[^']{3,})'|((?:"[^"]{3,}"|'[^']{3,}'|[\\w$@.-]+):(?:"[^"]{3,}"|'[^']{3,}'|[\\w\${}@.-]+)))(?:\\s|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "curl"
      ],
      allowlists: [
        {
          regexes: [
            {
              source: "[^:]+:(?:change(?:it|me)|pass(?:word)?|pwd|test|token|\\*+|x+)",
              flags: ""
            },
            {
              source: `['"]?<[^>]+>['"]?:['"]?<[^>]+>|<[^:]+:[^>]+>['"]?`,
              flags: ""
            },
            {
              source: "[^:]+:\\[[^]]+]",
              flags: ""
            },
            {
              source: `['"]?[^:]+['"]?:['"]?\\$(?:\\d|\\w+|\\{(?:\\d|\\w+)})['"]?`,
              flags: ""
            },
            {
              source: "\\$\\([^)]+\\):\\$\\([^)]+\\)",
              flags: ""
            },
            {
              source: `['"]?\\$?{{[^}]+}}['"]?:['"]?\\$?{{[^}]+}}['"]?`,
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "databricks-api-token",
      regex: {
        source: `\\b(dapi[a-f0-9]{32}(?:-\\d)?)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "dapi"
      ]
    },
    {
      id: "datadog-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:datadog)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "datadog"
      ]
    },
    {
      id: "defined-networking-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:dnkey)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(dnkey-[a-z0-9=_\\-]{26}-[a-z0-9=_\\-]{52})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "dnkey"
      ]
    },
    {
      id: "digitalocean-access-token",
      regex: {
        source: `\\b(doo_v1_[a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "doo_v1_"
      ]
    },
    {
      id: "digitalocean-pat",
      regex: {
        source: `\\b(dop_v1_[a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "dop_v1_"
      ]
    },
    {
      id: "digitalocean-refresh-token",
      regex: {
        source: `\\b(dor_v1_[a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "dor_v1_"
      ]
    },
    {
      id: "discord-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:discord)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "discord"
      ]
    },
    {
      id: "discord-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:discord)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9]{18})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "discord"
      ]
    },
    {
      id: "discord-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:discord)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "discord"
      ]
    },
    {
      id: "doppler-api-token",
      regex: {
        source: "dp\\.pt\\.[a-zA-Z0-9]{43}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "dp.pt."
      ]
    },
    {
      id: "droneci-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:droneci)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "droneci"
      ]
    },
    {
      id: "dropbox-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:dropbox)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{15})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "dropbox"
      ]
    },
    {
      id: "dropbox-long-lived-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:dropbox)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{11}(AAAAAAAAAA)[a-z0-9\\-_=]{43})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "dropbox"
      ]
    },
    {
      id: "dropbox-short-lived-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:dropbox)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(sl\\.[a-z0-9\\-=_]{135})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "dropbox"
      ]
    },
    {
      id: "duffel-api-token",
      regex: {
        source: "duffel_(?:test|live)_[a-zA-Z0-9_\\-=]{43}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "duffel_"
      ]
    },
    {
      id: "dynatrace-api-token",
      regex: {
        source: "dt0c01\\.[a-zA-Z0-9]{24}\\.[a-zA-Z0-9]{64}",
        flags: ""
      },
      entropy: 4,
      keywords: [
        "dt0c01."
      ]
    },
    {
      id: "easypost-api-token",
      regex: {
        source: "\\bEZAK[a-zA-Z0-9]{54}\\b",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "ezak"
      ]
    },
    {
      id: "easypost-test-api-token",
      regex: {
        source: "\\bEZTK[a-zA-Z0-9]{54}\\b",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "eztk"
      ]
    },
    {
      id: "etsy-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:(?:ETSY|[Ee]tsy))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-zA-Z0-9]{24})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "etsy"
      ]
    },
    {
      id: "facebook-access-token",
      regex: {
        source: `\\b(\\d{15,16}(\\||%)[0-9a-z\\-_]{27,40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "facebook"
      ]
    },
    {
      id: "facebook-page-access-token",
      regex: {
        source: `\\b(EAA[MC][a-zA-Z0-9]{100,})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "eaac",
        "eaam"
      ]
    },
    {
      id: "facebook-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:facebook)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "facebook"
      ]
    },
    {
      id: "fastly-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:fastly)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "fastly"
      ]
    },
    {
      id: "finicity-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:finicity)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "finicity"
      ]
    },
    {
      id: "finicity-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:finicity)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{20})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "finicity"
      ]
    },
    {
      id: "finnhub-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:finnhub)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{20})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "finnhub"
      ]
    },
    {
      id: "flickr-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:flickr)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "flickr"
      ]
    },
    {
      id: "flutterwave-encryption-key",
      regex: {
        source: "FLWSECK_TEST-[a-hA-H0-9]{12}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "flwseck_test"
      ]
    },
    {
      id: "flutterwave-public-key",
      regex: {
        source: "FLWPUBK_TEST-[a-hA-H0-9]{32}-[xX]",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "flwpubk_test"
      ]
    },
    {
      id: "flutterwave-secret-key",
      regex: {
        source: "FLWSECK_TEST-[a-hA-H0-9]{32}-[xX]",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "flwseck_test"
      ]
    },
    {
      id: "flyio-access-token",
      regex: {
        source: `\\b((?:fo1_[\\w-]{43}|fm1[ar]_[a-zA-Z0-9+\\/]{100,}={0,3}|fm2_[a-zA-Z0-9+\\/]{100,}={0,3}))(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "fm1",
        "fm2_",
        "fo1_"
      ]
    },
    {
      id: "frameio-api-token",
      regex: {
        source: "fio-u-[a-zA-Z0-9\\-_=]{64}",
        flags: ""
      },
      keywords: [
        "fio-u-"
      ]
    },
    {
      id: "freemius-secret-key",
      regex: {
        source: `["']secret_key["']\\s*=>\\s*["'](sk_[\\S]{29})["']`,
        flags: "i"
      },
      path: {
        source: "\\.php$",
        flags: "i"
      },
      keywords: [
        "secret_key"
      ]
    },
    {
      id: "freshbooks-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:freshbooks)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "freshbooks"
      ]
    },
    {
      id: "gcp-api-key",
      regex: {
        source: `\\b(AIza[\\w-]{35})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "aiza"
      ],
      allowlists: [
        {
          regexes: [
            {
              source: "AIzaSyabcdefghijklmnopqrstuvwxyz1234567",
              flags: ""
            },
            {
              source: "AIzaSyAnLA7NfeLquW1tJFpx_eQCxoX-oo6YyIs",
              flags: ""
            },
            {
              source: "AIzaSyCkEhVjf3pduRDt6d1yKOMitrUEke8agEM",
              flags: ""
            },
            {
              source: "AIzaSyDMAScliyLx7F0NPDEJi1QmyCgHIAODrlU",
              flags: ""
            },
            {
              source: "AIzaSyD3asb-2pEZVqMkmL6M9N6nHZRR_znhrh0",
              flags: ""
            },
            {
              source: "AIzayDNSXIbFmlXbIE6mCzDLQAqITYefhixbX4A",
              flags: ""
            },
            {
              source: "AIzaSyAdOS2zB6NCsk1pCdZ4-P6GBdi_UUPwX7c",
              flags: ""
            },
            {
              source: "AIzaSyASWm6HmTMdYWpgMnjRBjxcQ9CKctWmLd4",
              flags: ""
            },
            {
              source: "AIzaSyANUvH9H9BsUccjsu2pCmEkOPjjaXeDQgY",
              flags: ""
            },
            {
              source: "AIzaSyA5_iVawFQ8ABuTZNUdcwERLJv_a_p4wtM",
              flags: ""
            },
            {
              source: "AIzaSyA4UrcGxgwQFTfaI3no3t7Lt1sjmdnP5sQ",
              flags: ""
            },
            {
              source: "AIzaSyDSb51JiIcB6OJpwwMicseKRhhrOq1cS7g",
              flags: ""
            },
            {
              source: "AIzaSyBF2RrAIm4a0mO64EShQfqfd2AFnzAvvuU",
              flags: ""
            },
            {
              source: "AIzaSyBcE-OOIbhjyR83gm4r2MFCu4MJmprNXsw",
              flags: ""
            },
            {
              source: "AIzaSyB8qGxt4ec15vitgn44duC5ucxaOi4FmqE",
              flags: ""
            },
            {
              source: "AIzaSyA8vmApnrHNFE0bApF4hoZ11srVL_n0nvY",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "generic-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:[aA][cC][cC][eE][sS][sS]|[aA][uU][tT][hH]|(?:[Aa]pi|API)|[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL]|[cC][rR][eE][dD][sS]|[kK][eE][yY]|[pP][aA][sS][sS][wW](?:[oO][rR])?[dD]|[sS][eE][cC][rR][eE][tT]|[tT][oO][kK][eE][nN])(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([\\w.=-]{10,150}|[a-zA-Z0-9][a-zA-Z0-9+/]{11,}={0,3})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)`,
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "access",
        "api",
        "auth",
        "credential",
        "creds",
        "key",
        "passwd",
        "password",
        "secret",
        "token"
      ],
      allowlists: [
        {
          regexes: [
            {
              source: "^[a-zA-Z_.-]+$",
              flags: ""
            }
          ]
        },
        {
          regexTarget: "match",
          regexes: [
            {
              source: "(?:[aA][cC][cC][eE][sS][sS](?:[iI][bB][iI][lL][iI][tT][yY]|[oO][rR])|[aA][cC][cC][eE][sS][sS][_.-]?[iI][dD]|[rR][aA][nN][dD][oO][mM][_.-]?[aA][cC][cC][eE][sS][sS]|[aA][pP][iI][_.-]?(?:[iI][dD]|[nN][aA][mM][eE]|[vV][eE][rR][sS][iI][oO][nN])|[rR][aA][pP][iI][dD]|[cC][aA][pP][iI][tT][aA][lL]|[a-zA-Z0-9-]*?[aA][pP][iI][a-zA-Z0-9-]*?:[jJ][aA][rR]:|[aA][uU][tT][hH][oO][rR]|[xX]-[mM][sS]-[eE][xX][cC][hH][aA][nN][gG][eE]-[oO][rR][gG][aA][nN][iI][zZ][aA][tT][iI][oO][nN]-[aA][uU][tT][hH]|[aA][uU][tT][hH][eE][nN][tT][iI][cC][aA][tT][iI][oO][nN]-[rR][eE][sS][uU][lL][tT][sS]|(?:[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]?[_.-]?[iI][dD]|[wW][iI][tT][hH][cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS])|(?:[bB][uU][cC][kK][eE][tT]|[fF][oO][rR][eE][iI][gG][nN]|[hH][oO][tT]|[iI][dD][xX]|[nN][aA][tT][uU][rR][aA][lL]|[pP][rR][iI][mM][aA][rR][yY]|[pP][uU][bB](?:[lL][iI][cC])?|[sS][cC][hH][eE][mM][aA]|[sS][eE][qQ][uU][eE][nN][cC][eE])[_.-]?[kK][eE][yY]|(?:[tT][uU][rR][kK][eE][yY])|[kK][eE][yY][_.-]?(?:[aA][lL][iI][aA][sS]|[bB][oO][aA][rR][dD]|[cC][oO][dD][eE]|[fF][rR][aA][mM][eE]|[iI][dD]|[lL][eE][nN][gG][tT][hH]|[mM][eE][sS][hH]|[nN][aA][mM][eE]|[pP][aA][iI][rR]|[pP][rR][eE][sS][sS](?:[eE][dD])?|[rR][iI][nN][gG]|[sS][eE][lL][eE][cC][tT][oO][rR]|[sS][iI][gG][nN][aA][tT][uU][rR][eE]|[sS][iI][zZ][eE]|[sS][tT][oO][nN][eE]|[sS][tT][oO][rR][eE][tT][yY][pP][eE]|[wW][oO][rR][dD]|[uU][pP]|[dD][oO][wW][nN]|[lL][eE][fF][tT]|[rR][iI][gG][hH][tT])|[kK][eE][yY][_.-]?[vV][aA][uU][lL][tT][_.-]?(?:[iI][dD]|[nN][aA][mM][eE])|[kK][eE][yY][vV][aA][uU][lL][tT][tT][oO][sS][tT][oO][rR][eE][sS][eE][cC][rR][eE][tT][sS]|[kK][eE][yY](?:[sS][tT][oO][rR][eE]|[tT][aA][bB])[_.-]?(?:[fF][iI][lL][eE]|[pP][aA][tT][hH])|[iI][sS][sS][uU][eE][rR][kK][eE][yY][hH][aA][sS][hH]|(?:[DdMm]onkey|[DM]ONKEY)|[kK][eE][yY][iI][nN][gG]|(?:[sS][eE][cC][rR][eE][tT])[_.-]?(?:[lL][eE][nN][gG][tT][hH]|[nN][aA][mM][eE]|[sS][iI][zZ][eE])|[uU][sS][eE][rR][sS][eE][cC][rR][eE][tT][sS][iI][dD]|(?:[cC][sS][rR][fF])[_.-]?[tT][oO][kK][eE][nN]|(?:[iI][oO]\\.[jJ][sS][oO][nN][wW][eE][bB][tT][oO][kK][eE][nN][ \\t]?:[ \\t]?[\\w-]+)|(?:[aA][pP][iI]|[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]|[tT][oO][kK][eE][nN])[_.-]?(?:[eE][nN][dD][pP][oO][iI][nN][tT]|[uU][rR][iIlL])|[pP][uU][bB][lL][iI][cC][_.-]?[tT][oO][kK][eE][nN]|(?:[kK][eE][yY]|[tT][oO][kK][eE][nN])[_.-]?[fF][iI][lL][eE]|(?:(?:[A-Z_]+=\\n[A-Z_]+=|[a-z_]+=\\n[a-z_]+=)(?:\\n|$))|(?:(?:[A-Z.]+=\\n[A-Z.]+=|[a-z.]+=\\n[a-z.]+=)(?:\\n|$)))",
              flags: ""
            }
          ],
          stopwords: [
            "000000",
            "6fe4476ee5a1832882e326b506d14126",
            "_ec2_",
            "aaaaaa",
            "about",
            "abstract",
            "academy",
            "acces",
            "account",
            "act-",
            "act.",
            "act_",
            "action",
            "active",
            "actively",
            "activity",
            "adapter",
            "add-",
            "add-on",
            "add.",
            "add_",
            "addon",
            "addres",
            "admin",
            "adobe",
            "advanced",
            "adventure",
            "agent",
            "agile",
            "air-",
            "air.",
            "air_",
            "ajax",
            "akka",
            "alert",
            "alfred",
            "algorithm",
            "all-",
            "all.",
            "all_",
            "alloy",
            "alpha",
            "amazon",
            "amqp",
            "analysi",
            "analytic",
            "analyzer",
            "android",
            "angular",
            "angularj",
            "animate",
            "animation",
            "another",
            "ansible",
            "answer",
            "ant-",
            "ant.",
            "ant_",
            "any-",
            "any.",
            "any_",
            "apache",
            "app-",
            "app.",
            "app_",
            "apple",
            "arch",
            "archive",
            "archived",
            "arduino",
            "array",
            "art-",
            "art.",
            "art_",
            "article",
            "asp-",
            "asp.",
            "asp_",
            "asset",
            "async",
            "atom",
            "attention",
            "audio",
            "audit",
            "aura",
            "auth",
            "author",
            "authorize",
            "auto",
            "automated",
            "automatic",
            "awesome",
            "aws_",
            "azure",
            "back",
            "backbone",
            "backend",
            "backup",
            "bar-",
            "bar.",
            "bar_",
            "base",
            "based",
            "bash",
            "basic",
            "batch",
            "been",
            "beer",
            "behavior",
            "being",
            "benchmark",
            "best",
            "beta",
            "better",
            "big-",
            "big.",
            "big_",
            "binary",
            "binding",
            "bit-",
            "bit.",
            "bit_",
            "bitcoin",
            "block",
            "blog",
            "board",
            "book",
            "bookmark",
            "boost",
            "boot",
            "bootstrap",
            "bosh",
            "bot-",
            "bot.",
            "bot_",
            "bower",
            "box-",
            "box.",
            "box_",
            "boxen",
            "bracket",
            "branch",
            "bridge",
            "browser",
            "brunch",
            "buffer",
            "bug-",
            "bug.",
            "bug_",
            "build",
            "builder",
            "building",
            "buildout",
            "buildpack",
            "built",
            "bundle",
            "busines",
            "but-",
            "but.",
            "but_",
            "button",
            "cache",
            "caching",
            "cakephp",
            "calendar",
            "call",
            "camera",
            "campfire",
            "can-",
            "can.",
            "can_",
            "canva",
            "captcha",
            "capture",
            "card",
            "carousel",
            "case",
            "cassandra",
            "cat-",
            "cat.",
            "cat_",
            "category",
            "center",
            "cento",
            "challenge",
            "change",
            "changelog",
            "channel",
            "chart",
            "chat",
            "cheat",
            "check",
            "checker",
            "chef",
            "ches",
            "chinese",
            "chosen",
            "chrome",
            "ckeditor",
            "clas",
            "classe",
            "classic",
            "clean",
            "cli-",
            "cli.",
            "cli_",
            "client",
            "clojure",
            "clone",
            "closure",
            "cloud",
            "club",
            "cluster",
            "cms-",
            "cms_",
            "coco",
            "code",
            "coding",
            "coffee",
            "color",
            "combination",
            "combo",
            "command",
            "commander",
            "comment",
            "commit",
            "common",
            "community",
            "compas",
            "compiler",
            "complete",
            "component",
            "composer",
            "computer",
            "computing",
            "con-",
            "con.",
            "con_",
            "concept",
            "conf",
            "config",
            "connect",
            "connector",
            "console",
            "contact",
            "container",
            "contao",
            "content",
            "contest",
            "context",
            "control",
            "convert",
            "converter",
            "conway'",
            "cookbook",
            "cookie",
            "cool",
            "copy",
            "cordova",
            "core",
            "couchbase",
            "couchdb",
            "countdown",
            "counter",
            "course",
            "craft",
            "crawler",
            "create",
            "creating",
            "creator",
            "credential",
            "crm-",
            "crm.",
            "crm_",
            "cros",
            "crud",
            "csv-",
            "csv.",
            "csv_",
            "cube",
            "cucumber",
            "cuda",
            "current",
            "currently",
            "custom",
            "daemon",
            "dark",
            "dart",
            "dash",
            "dashboard",
            "data",
            "database",
            "date",
            "day-",
            "day.",
            "day_",
            "dead",
            "debian",
            "debug",
            "debugger",
            "deck",
            "define",
            "del-",
            "del.",
            "del_",
            "delete",
            "demo",
            "deploy",
            "design",
            "designer",
            "desktop",
            "detection",
            "detector",
            "dev-",
            "dev.",
            "dev_",
            "develop",
            "developer",
            "device",
            "devise",
            "diff",
            "digital",
            "directive",
            "directory",
            "discovery",
            "display",
            "django",
            "dns-",
            "dns_",
            "doc-",
            "doc.",
            "doc_",
            "docker",
            "docpad",
            "doctrine",
            "document",
            "doe-",
            "doe.",
            "doe_",
            "dojo",
            "dom-",
            "dom.",
            "dom_",
            "domain",
            "don't",
            "done",
            "dot-",
            "dot.",
            "dot_",
            "dotfile",
            "download",
            "draft",
            "drag",
            "drill",
            "drive",
            "driven",
            "driver",
            "drop",
            "dropbox",
            "drupal",
            "dsl-",
            "dsl.",
            "dsl_",
            "dynamic",
            "easy",
            "ecdsa",
            "eclipse",
            "edit",
            "editing",
            "edition",
            "editor",
            "element",
            "emac",
            "email",
            "embed",
            "embedded",
            "ember",
            "emitter",
            "emulator",
            "encoding",
            "endpoint",
            "engine",
            "english",
            "enhanced",
            "entity",
            "entry",
            "env_",
            "episode",
            "erlang",
            "error",
            "espresso",
            "event",
            "evented",
            "example",
            "exchange",
            "exercise",
            "experiment",
            "expire",
            "exploit",
            "explorer",
            "export",
            "exporter",
            "expres",
            "ext-",
            "ext.",
            "ext_",
            "extended",
            "extension",
            "external",
            "extra",
            "extractor",
            "fabric",
            "facebook",
            "factory",
            "fake",
            "fast",
            "feature",
            "feed",
            "fewfwef",
            "ffmpeg",
            "field",
            "file",
            "filter",
            "find",
            "finder",
            "firefox",
            "firmware",
            "first",
            "fish",
            "fix-",
            "fix_",
            "flash",
            "flask",
            "flat",
            "flex",
            "flexible",
            "flickr",
            "flow",
            "fluent",
            "fluentd",
            "fluid",
            "folder",
            "font",
            "force",
            "foreman",
            "fork",
            "form",
            "format",
            "formatter",
            "forum",
            "foundry",
            "framework",
            "free",
            "friend",
            "friendly",
            "front-end",
            "frontend",
            "ftp-",
            "ftp.",
            "ftp_",
            "fuel",
            "full",
            "fun-",
            "fun.",
            "fun_",
            "func",
            "future",
            "gaia",
            "gallery",
            "game",
            "gateway",
            "gem-",
            "gem.",
            "gem_",
            "gen-",
            "gen.",
            "gen_",
            "general",
            "generator",
            "generic",
            "genetic",
            "get-",
            "get.",
            "get_",
            "getenv",
            "getting",
            "ghost",
            "gist",
            "git-",
            "git.",
            "git_",
            "github",
            "gitignore",
            "gitlab",
            "glas",
            "gmail",
            "gnome",
            "gnu-",
            "gnu.",
            "gnu_",
            "goal",
            "golang",
            "gollum",
            "good",
            "google",
            "gpu-",
            "gpu.",
            "gpu_",
            "gradle",
            "grail",
            "graph",
            "graphic",
            "great",
            "grid",
            "groovy",
            "group",
            "grunt",
            "guard",
            "gui-",
            "gui.",
            "gui_",
            "guide",
            "guideline",
            "gulp",
            "gwt-",
            "gwt.",
            "gwt_",
            "hack",
            "hackathon",
            "hacker",
            "hacking",
            "hadoop",
            "haml",
            "handler",
            "hardware",
            "has-",
            "has_",
            "hash",
            "haskell",
            "have",
            "haxe",
            "hello",
            "help",
            "helper",
            "here",
            "hero",
            "heroku",
            "high",
            "hipchat",
            "history",
            "home",
            "homebrew",
            "homepage",
            "hook",
            "host",
            "hosting",
            "hot-",
            "hot.",
            "hot_",
            "house",
            "how-",
            "how.",
            "how_",
            "html",
            "http",
            "hub-",
            "hub.",
            "hub_",
            "hubot",
            "human",
            "icon",
            "ide-",
            "ide.",
            "ide_",
            "idea",
            "identity",
            "idiomatic",
            "image",
            "impact",
            "import",
            "important",
            "importer",
            "impres",
            "index",
            "infinite",
            "info",
            "injection",
            "inline",
            "input",
            "inside",
            "inspector",
            "instagram",
            "install",
            "installer",
            "instant",
            "intellij",
            "interface",
            "internet",
            "interview",
            "into",
            "intro",
            "ionic",
            "iphone",
            "ipython",
            "irc-",
            "irc_",
            "iso-",
            "iso.",
            "iso_",
            "issue",
            "jade",
            "jasmine",
            "java",
            "jbos",
            "jekyll",
            "jenkin",
            "jetbrains",
            "job-",
            "job.",
            "job_",
            "joomla",
            "jpa-",
            "jpa.",
            "jpa_",
            "jquery",
            "json",
            "just",
            "kafka",
            "karma",
            "kata",
            "kernel",
            "keyboard",
            "kindle",
            "kit-",
            "kit.",
            "kit_",
            "kitchen",
            "knife",
            "koan",
            "kohana",
            "lab-",
            "lab.",
            "lab_",
            "lambda",
            "lamp",
            "language",
            "laravel",
            "last",
            "latest",
            "latex",
            "launcher",
            "layer",
            "layout",
            "lazy",
            "ldap",
            "leaflet",
            "league",
            "learn",
            "learning",
            "led-",
            "led.",
            "led_",
            "leetcode",
            "les-",
            "les.",
            "les_",
            "level",
            "leveldb",
            "lib-",
            "lib.",
            "lib_",
            "librarie",
            "library",
            "license",
            "life",
            "liferay",
            "light",
            "lightbox",
            "like",
            "line",
            "link",
            "linked",
            "linkedin",
            "linux",
            "lisp",
            "list",
            "lite",
            "little",
            "load",
            "loader",
            "local",
            "location",
            "lock",
            "log-",
            "log.",
            "log_",
            "logger",
            "logging",
            "logic",
            "login",
            "logstash",
            "longer",
            "look",
            "love",
            "lua-",
            "lua.",
            "lua_",
            "mac-",
            "mac.",
            "mac_",
            "machine",
            "made",
            "magento",
            "magic",
            "mail",
            "make",
            "maker",
            "making",
            "man-",
            "man.",
            "man_",
            "manage",
            "manager",
            "manifest",
            "manual",
            "map-",
            "map.",
            "map_",
            "mapper",
            "mapping",
            "markdown",
            "markup",
            "master",
            "math",
            "matrix",
            "maven",
            "md5",
            "mean",
            "media",
            "mediawiki",
            "meetup",
            "memcached",
            "memory",
            "menu",
            "merchant",
            "message",
            "messaging",
            "meta",
            "metadata",
            "meteor",
            "method",
            "metric",
            "micro",
            "middleman",
            "migration",
            "minecraft",
            "miner",
            "mini",
            "minimal",
            "mirror",
            "mit-",
            "mit.",
            "mit_",
            "mobile",
            "mocha",
            "mock",
            "mod-",
            "mod.",
            "mod_",
            "mode",
            "model",
            "modern",
            "modular",
            "module",
            "modx",
            "money",
            "mongo",
            "mongodb",
            "mongoid",
            "mongoose",
            "monitor",
            "monkey",
            "more",
            "motion",
            "moved",
            "movie",
            "mozilla",
            "mqtt",
            "mule",
            "multi",
            "multiple",
            "music",
            "mustache",
            "mvc-",
            "mvc.",
            "mvc_",
            "mysql",
            "nagio",
            "name",
            "native",
            "need",
            "neo-",
            "neo.",
            "neo_",
            "nest",
            "nested",
            "net-",
            "net.",
            "net_",
            "nette",
            "network",
            "new-",
            "new.",
            "new_",
            "next",
            "nginx",
            "ninja",
            "nlp-",
            "nlp.",
            "nlp_",
            "node",
            "nodej",
            "nosql",
            "not-",
            "not.",
            "not_",
            "note",
            "notebook",
            "notepad",
            "notice",
            "notifier",
            "now-",
            "now.",
            "now_",
            "number",
            "oauth",
            "object",
            "objective",
            "obsolete",
            "ocaml",
            "octopres",
            "official",
            "old-",
            "old.",
            "old_",
            "onboard",
            "online",
            "only",
            "open",
            "opencv",
            "opengl",
            "openshift",
            "openwrt",
            "option",
            "oracle",
            "org-",
            "org.",
            "org_",
            "origin",
            "original",
            "orm-",
            "orm.",
            "orm_",
            "osx-",
            "osx_",
            "our-",
            "our.",
            "our_",
            "out-",
            "out.",
            "out_",
            "output",
            "over",
            "overview",
            "own-",
            "own.",
            "own_",
            "pack",
            "package",
            "packet",
            "page",
            "panel",
            "paper",
            "paperclip",
            "para",
            "parallax",
            "parallel",
            "parse",
            "parser",
            "parsing",
            "particle",
            "party",
            "password",
            "patch",
            "path",
            "pattern",
            "payment",
            "paypal",
            "pdf-",
            "pdf.",
            "pdf_",
            "pebble",
            "people",
            "perl",
            "personal",
            "phalcon",
            "phoenix",
            "phone",
            "phonegap",
            "photo",
            "php-",
            "php.",
            "php_",
            "physic",
            "picker",
            "pipeline",
            "platform",
            "play",
            "player",
            "please",
            "plu-",
            "plu.",
            "plu_",
            "plug-in",
            "plugin",
            "plupload",
            "png-",
            "png.",
            "png_",
            "poker",
            "polyfill",
            "polymer",
            "pool",
            "pop-",
            "pop.",
            "pop_",
            "popcorn",
            "popup",
            "port",
            "portable",
            "portal",
            "portfolio",
            "post",
            "power",
            "powered",
            "powerful",
            "prelude",
            "pretty",
            "preview",
            "principle",
            "print",
            "pro-",
            "pro.",
            "pro_",
            "problem",
            "proc",
            "product",
            "profile",
            "profiler",
            "program",
            "progres",
            "project",
            "protocol",
            "prototype",
            "provider",
            "proxy",
            "public",
            "pull",
            "puppet",
            "pure",
            "purpose",
            "push",
            "pusher",
            "pyramid",
            "python",
            "quality",
            "query",
            "queue",
            "quick",
            "rabbitmq",
            "rack",
            "radio",
            "rail",
            "railscast",
            "random",
            "range",
            "raspberry",
            "rdf-",
            "rdf.",
            "rdf_",
            "react",
            "reactive",
            "read",
            "reader",
            "readme",
            "ready",
            "real",
            "real-time",
            "reality",
            "realtime",
            "recipe",
            "recorder",
            "red-",
            "red.",
            "red_",
            "reddit",
            "redi",
            "redmine",
            "reference",
            "refinery",
            "refresh",
            "registry",
            "related",
            "release",
            "remote",
            "rendering",
            "repo",
            "report",
            "request",
            "require",
            "required",
            "requirej",
            "research",
            "resource",
            "response",
            "resque",
            "rest",
            "restful",
            "resume",
            "reveal",
            "reverse",
            "review",
            "riak",
            "rich",
            "right",
            "ring",
            "robot",
            "role",
            "room",
            "router",
            "routing",
            "rpc-",
            "rpc.",
            "rpc_",
            "rpg-",
            "rpg.",
            "rpg_",
            "rspec",
            "ruby-",
            "ruby.",
            "ruby_",
            "rule",
            "run-",
            "run.",
            "run_",
            "runner",
            "running",
            "runtime",
            "rust",
            "rvm-",
            "rvm.",
            "rvm_",
            "salt",
            "sample",
            "sandbox",
            "sas-",
            "sas.",
            "sas_",
            "sbt-",
            "sbt.",
            "sbt_",
            "scala",
            "scalable",
            "scanner",
            "schema",
            "scheme",
            "school",
            "science",
            "scraper",
            "scratch",
            "screen",
            "script",
            "scroll",
            "scs-",
            "scs.",
            "scs_",
            "sdk-",
            "sdk.",
            "sdk_",
            "sdl-",
            "sdl.",
            "sdl_",
            "search",
            "secure",
            "security",
            "see-",
            "see.",
            "see_",
            "seed",
            "select",
            "selector",
            "selenium",
            "semantic",
            "sencha",
            "send",
            "sentiment",
            "serie",
            "server",
            "service",
            "session",
            "set-",
            "set.",
            "set_",
            "setting",
            "setup",
            "sha1",
            "sha2",
            "sha256",
            "share",
            "shared",
            "sharing",
            "sheet",
            "shell",
            "shield",
            "shipping",
            "shop",
            "shopify",
            "shortener",
            "should",
            "show",
            "showcase",
            "side",
            "silex",
            "simple",
            "simulator",
            "single",
            "site",
            "skeleton",
            "sketch",
            "skin",
            "slack",
            "slide",
            "slider",
            "slim",
            "small",
            "smart",
            "smtp",
            "snake",
            "snapshot",
            "snippet",
            "soap",
            "social",
            "socket",
            "software",
            "solarized",
            "solr",
            "solution",
            "solver",
            "some",
            "soon",
            "source",
            "space",
            "spark",
            "spatial",
            "spec",
            "sphinx",
            "spine",
            "spotify",
            "spree",
            "spring",
            "sprite",
            "sql-",
            "sql.",
            "sql_",
            "sqlite",
            "ssh-",
            "ssh.",
            "ssh_",
            "stack",
            "staging",
            "standard",
            "stanford",
            "start",
            "started",
            "starter",
            "startup",
            "stat",
            "statamic",
            "state",
            "static",
            "statistic",
            "statsd",
            "statu",
            "steam",
            "step",
            "still",
            "stm-",
            "stm.",
            "stm_",
            "storage",
            "store",
            "storm",
            "story",
            "strategy",
            "stream",
            "streaming",
            "string",
            "stripe",
            "structure",
            "studio",
            "study",
            "stuff",
            "style",
            "sublime",
            "sugar",
            "suite",
            "summary",
            "super",
            "support",
            "supported",
            "svg-",
            "svg.",
            "svg_",
            "svn-",
            "svn.",
            "svn_",
            "swagger",
            "swift",
            "switch",
            "switcher",
            "symfony",
            "symphony",
            "sync",
            "synopsi",
            "syntax",
            "system",
            "tab-",
            "tab.",
            "tab_",
            "table",
            "tag-",
            "tag.",
            "tag_",
            "talk",
            "target",
            "task",
            "tcp-",
            "tcp.",
            "tcp_",
            "tdd-",
            "tdd.",
            "tdd_",
            "team",
            "tech",
            "template",
            "term",
            "terminal",
            "testing",
            "tetri",
            "text",
            "textmate",
            "theme",
            "theory",
            "three",
            "thrift",
            "time",
            "timeline",
            "timer",
            "tiny",
            "tinymce",
            "tip-",
            "tip.",
            "tip_",
            "title",
            "todo",
            "todomvc",
            "token",
            "tool",
            "toolbox",
            "toolkit",
            "top-",
            "top.",
            "top_",
            "tornado",
            "touch",
            "tower",
            "tracker",
            "tracking",
            "traffic",
            "training",
            "transfer",
            "translate",
            "transport",
            "tree",
            "trello",
            "try-",
            "try.",
            "try_",
            "tumblr",
            "tut-",
            "tut.",
            "tut_",
            "tutorial",
            "tweet",
            "twig",
            "twitter",
            "type",
            "typo",
            "ubuntu",
            "uiview",
            "ultimate",
            "under",
            "unit",
            "unity",
            "universal",
            "unix",
            "update",
            "updated",
            "upgrade",
            "upload",
            "uploader",
            "uri-",
            "uri.",
            "uri_",
            "url-",
            "url.",
            "url_",
            "usage",
            "usb-",
            "usb.",
            "usb_",
            "use-",
            "use.",
            "use_",
            "used",
            "useful",
            "user",
            "using",
            "util",
            "utilitie",
            "utility",
            "vagrant",
            "validator",
            "value",
            "variou",
            "varnish",
            "version",
            "via-",
            "via.",
            "via_",
            "video",
            "view",
            "viewer",
            "vim-",
            "vim.",
            "vim_",
            "vimrc",
            "virtual",
            "vision",
            "visual",
            "vpn",
            "want",
            "warning",
            "watch",
            "watcher",
            "wave",
            "way-",
            "way.",
            "way_",
            "weather",
            "web-",
            "web_",
            "webapp",
            "webgl",
            "webhook",
            "webkit",
            "webrtc",
            "website",
            "websocket",
            "welcome",
            "what",
            "what'",
            "when",
            "where",
            "which",
            "why-",
            "why.",
            "why_",
            "widget",
            "wifi",
            "wiki",
            "win-",
            "win.",
            "win_",
            "window",
            "wip-",
            "wip.",
            "wip_",
            "within",
            "without",
            "wizard",
            "word",
            "wordpres",
            "work",
            "worker",
            "workflow",
            "working",
            "workshop",
            "world",
            "wrapper",
            "write",
            "writer",
            "writing",
            "written",
            "www-",
            "www.",
            "www_",
            "xamarin",
            "xcode",
            "xml-",
            "xml.",
            "xml_",
            "xmpp",
            "xxxxxx",
            "yahoo",
            "yaml",
            "yandex",
            "yeoman",
            "yet-",
            "yet.",
            "yet_",
            "yii-",
            "yii.",
            "yii_",
            "youtube",
            "yui-",
            "yui.",
            "yui_",
            "zend",
            "zero",
            "zip-",
            "zip.",
            "zip_",
            "zsh-",
            "zsh.",
            "zsh_"
          ]
        },
        {
          regexTarget: "line",
          regexes: [
            {
              source: "--mount=type=secret,",
              flags: ""
            },
            {
              source: `import[ \\t]+{[ \\t\\w,]+}[ \\t]+from[ \\t]+['"][^'"]+['"]`,
              flags: ""
            }
          ]
        },
        {
          condition: "AND",
          regexTarget: "line",
          paths: [
            {
              source: "\\.bb$",
              flags: ""
            },
            {
              source: "\\.bbappend$",
              flags: ""
            },
            {
              source: "\\.bbclass$",
              flags: ""
            },
            {
              source: "\\.inc$",
              flags: ""
            }
          ],
          regexes: [
            {
              source: 'LICENSE[^=]*=\\s*"[^"]+',
              flags: ""
            },
            {
              source: 'LIC_FILES_CHKSUM[^=]*=\\s*"[^"]+',
              flags: ""
            },
            {
              source: 'SRC[^=]*=\\s*"[a-zA-Z0-9]+',
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "github-app-token",
      regex: {
        source: "(?:ghu|ghs)_[0-9a-zA-Z]{36}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "ghs_",
        "ghu_"
      ],
      allowlists: [
        {
          paths: [
            {
              source: "(?:^|/)@octokit/auth-token/README\\.md$",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "github-fine-grained-pat",
      regex: {
        source: "github_pat_\\w{82}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "github_pat_"
      ]
    },
    {
      id: "github-oauth",
      regex: {
        source: "gho_[0-9a-zA-Z]{36}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "gho_"
      ]
    },
    {
      id: "github-pat",
      regex: {
        source: "ghp_[0-9a-zA-Z]{36}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "ghp_"
      ],
      allowlists: [
        {
          paths: [
            {
              source: "(?:^|/)@octokit/auth-token/README\\.md$",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "github-refresh-token",
      regex: {
        source: "ghr_[0-9a-zA-Z]{36}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "ghr_"
      ]
    },
    {
      id: "gitlab-cicd-job-token",
      regex: {
        source: "glcbt-[0-9a-zA-Z]{1,5}_[0-9a-zA-Z_-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glcbt-"
      ]
    },
    {
      id: "gitlab-deploy-token",
      regex: {
        source: "gldt-[0-9a-zA-Z_\\-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "gldt-"
      ]
    },
    {
      id: "gitlab-feature-flag-client-token",
      regex: {
        source: "glffct-[0-9a-zA-Z_\\-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glffct-"
      ]
    },
    {
      id: "gitlab-feed-token",
      regex: {
        source: "glft-[0-9a-zA-Z_\\-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glft-"
      ]
    },
    {
      id: "gitlab-incoming-mail-token",
      regex: {
        source: "glimt-[0-9a-zA-Z_\\-]{25}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glimt-"
      ]
    },
    {
      id: "gitlab-kubernetes-agent-token",
      regex: {
        source: "glagent-[0-9a-zA-Z_\\-]{50}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glagent-"
      ]
    },
    {
      id: "gitlab-oauth-app-secret",
      regex: {
        source: "gloas-[0-9a-zA-Z_\\-]{64}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "gloas-"
      ]
    },
    {
      id: "gitlab-pat",
      regex: {
        source: "glpat-[\\w-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glpat-"
      ]
    },
    {
      id: "gitlab-pat-routable",
      regex: {
        source: "\\bglpat-[0-9a-zA-Z_-]{27,300}\\.[0-9a-z]{2}[0-9a-z]{7}\\b",
        flags: ""
      },
      entropy: 4,
      keywords: [
        "glpat-"
      ]
    },
    {
      id: "gitlab-ptt",
      regex: {
        source: "glptt-[0-9a-f]{40}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glptt-"
      ]
    },
    {
      id: "gitlab-rrt",
      regex: {
        source: "GR1348941[\\w-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "gr1348941"
      ]
    },
    {
      id: "gitlab-runner-authentication-token",
      regex: {
        source: "glrt-[0-9a-zA-Z_\\-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glrt-"
      ]
    },
    {
      id: "gitlab-runner-authentication-token-routable",
      regex: {
        source: "\\bglrt-t\\d_[0-9a-zA-Z_\\-]{27,300}\\.[0-9a-z]{2}[0-9a-z]{7}\\b",
        flags: ""
      },
      entropy: 4,
      keywords: [
        "glrt-"
      ]
    },
    {
      id: "gitlab-scim-token",
      regex: {
        source: "glsoat-[0-9a-zA-Z_\\-]{20}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "glsoat-"
      ]
    },
    {
      id: "gitlab-session-cookie",
      regex: {
        source: "_gitlab_session=[0-9a-z]{32}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "_gitlab_session="
      ]
    },
    {
      id: "gitter-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:gitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9_-]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "gitter"
      ]
    },
    {
      id: "gocardless-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:gocardless)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(live_[a-z0-9\\-_=]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "gocardless",
        "live_"
      ]
    },
    {
      id: "grafana-api-key",
      regex: {
        source: `\\b(eyJrIjoi[A-Za-z0-9]{70,400}={0,3})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "eyjrijoi"
      ]
    },
    {
      id: "grafana-cloud-api-token",
      regex: {
        source: `\\b(glc_[A-Za-z0-9+/]{32,400}={0,3})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "glc_"
      ]
    },
    {
      id: "grafana-service-account-token",
      regex: {
        source: `\\b(glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "glsa_"
      ]
    },
    {
      id: "harness-api-key",
      regex: {
        source: "(?:pat|sat)\\.[a-zA-Z0-9_-]{22}\\.[a-zA-Z0-9]{24}\\.[a-zA-Z0-9]{20}",
        flags: ""
      },
      keywords: [
        "pat.",
        "sat."
      ]
    },
    {
      id: "hashicorp-tf-api-token",
      regex: {
        source: "[a-zA-Z0-9]{14}\\.(?:atlasv1)\\.[a-zA-Z0-9\\-_=]{60,70}",
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "atlasv1"
      ]
    },
    {
      id: "hashicorp-tf-password",
      regex: {
        source: `[\\w.-]{0,50}?(?:administrator_login_password|password)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}("[a-z0-9=_\\-]{8,20}")(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      path: {
        source: "\\.(?:tf|hcl)$",
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "administrator_login_password",
        "password"
      ]
    },
    {
      id: "heroku-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:heroku)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "heroku"
      ]
    },
    {
      id: "heroku-api-key-v2",
      regex: {
        source: `\\b((HRKU-AA[0-9a-zA-Z_-]{58}))(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "hrku-aa"
      ]
    },
    {
      id: "hubspot-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:hubspot)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "hubspot"
      ]
    },
    {
      id: "huggingface-access-token",
      regex: {
        source: `\\b(hf_(?:[a-zA-Z]{34}))(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "hf_"
      ]
    },
    {
      id: "huggingface-organization-api-token",
      regex: {
        source: `\\b(api_org_(?:[a-zA-Z]{34}))(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "api_org_"
      ]
    },
    {
      id: "infracost-api-token",
      regex: {
        source: `\\b(ico-[a-zA-Z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "ico-"
      ]
    },
    {
      id: "intercom-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:intercom)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{60})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "intercom"
      ]
    },
    {
      id: "intra42-client-secret",
      regex: {
        source: `\\b(s-s4t2(?:ud|af)-[aAbBcCdDeEfF0123456789]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "intra",
        "s-s4t2af-",
        "s-s4t2ud-"
      ]
    },
    {
      id: "jfrog-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:jfrog|artifactory|bintray|xray)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{73})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "artifactory",
        "bintray",
        "jfrog",
        "xray"
      ]
    },
    {
      id: "jfrog-identity-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:jfrog|artifactory|bintray|xray)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "artifactory",
        "bintray",
        "jfrog",
        "xray"
      ]
    },
    {
      id: "jwt",
      regex: {
        source: `\\b(ey[a-zA-Z0-9]{17,}\\.ey[a-zA-Z0-9\\/\\\\_-]{17,}\\.(?:[a-zA-Z0-9\\/\\\\_-]{10,}={0,2})?)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "ey"
      ]
    },
    {
      id: "jwt-base64",
      regex: {
        source: "\\bZXlK(?:(?<alg>aGJHY2lPaU)|(?<apu>aGNIVWlPaU)|(?<apv>aGNIWWlPaU)|(?<aud>aGRXUWlPaU)|(?<b64>aU5qUWlP)|(?<crit>amNtbDBJanBi)|(?<cty>amRIa2lPaU)|(?<epk>bGNHc2lPbn)|(?<enc>bGJtTWlPaU)|(?<jku>cWEzVWlPaU)|(?<jwk>cWQyc2lPb)|(?<iss>cGMzTWlPaU)|(?<iv>cGRpSTZJ)|(?<kid>cmFXUWlP)|(?<key_ops>clpYbGZiM0J6SWpwY)|(?<kty>cmRIa2lPaUp)|(?<nonce>dWIyNWpaU0k2)|(?<p2c>d01tTWlP)|(?<p2s>d01uTWlPaU)|(?<ppt>d2NIUWlPaU)|(?<sub>emRXSWlPaU)|(?<svt>emRuUWlP)|(?<tag>MFlXY2lPaU)|(?<typ>MGVYQWlPaUp)|(?<url>MWNtd2l)|(?<use>MWMyVWlPaUp)|(?<ver>MlpYSWlPaU)|(?<version>MlpYSnphVzl1SWpv)|(?<x>NElqb2)|(?<x5c>NE5XTWlP)|(?<x5t>NE5YUWlPaU)|(?<x5ts256>NE5YUWpVekkxTmlJNkl)|(?<x5u>NE5YVWlPaU)|(?<zip>NmFYQWlPaU))[a-zA-Z0-9\\/\\\\_+\\-\\r\\n]{40,}={0,2}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "zxlk"
      ]
    },
    {
      id: "kraken-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:kraken)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9\\/=_\\+\\-]{80,90})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "kraken"
      ]
    },
    {
      id: "kubernetes-secret-yaml",
      regex: {
        source: `(?:\\bkind:[ \\t]*["']?\\bsecret\\b["']?[\\s\\S]{0,200}?\\bdata:[\\s\\S]{0,100}?\\s+([\\w.-]+:(?:[ \\t]*(?:\\||>[-+]?)\\s+)?[ \\t]*(?:["']?[a-z0-9+/]{10,}={0,3}["']?|\\{\\{[ \\t\\w"|$:=,.-]+}}|""|''))|\\bdata:[\\s\\S]{0,100}?\\s+([\\w.-]+:(?:[ \\t]*(?:\\||>[-+]?)\\s+)?[ \\t]*(?:["']?[a-z0-9+/]{10,}={0,3}["']?|\\{\\{[ \\t\\w"|$:=,.-]+}}|""|''))[\\s\\S]{0,200}?\\bkind:[ \\t]*["']?\\bsecret\\b["']?)`,
        flags: "i"
      },
      path: {
        source: "\\.ya?ml$",
        flags: "i"
      },
      keywords: [
        "secret"
      ],
      allowlists: [
        {
          regexes: [
            {
              source: `[\\w.-]+:(?:[ \\t]*(?:\\||>[-+]?)\\s+)?[ \\t]*(?:\\{\\{[ \\t\\w"|$:=,.-]+}}|""|'')`,
              flags: ""
            }
          ]
        },
        {
          regexTarget: "match",
          regexes: [
            {
              source: "(kind:[\\s\\S]+\\n---\\n[\\s\\S]+\\bdata:|data:[\\s\\S]+\\n---\\n[\\s\\S]+\\bkind:)",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "kucoin-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:kucoin)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{24})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "kucoin"
      ]
    },
    {
      id: "kucoin-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:kucoin)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "kucoin"
      ]
    },
    {
      id: "launchdarkly-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:launchdarkly)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "launchdarkly"
      ]
    },
    {
      id: "linear-api-key",
      regex: {
        source: "lin_api_[a-zA-Z0-9]{40}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "lin_api_"
      ]
    },
    {
      id: "linear-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:linear)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "linear"
      ]
    },
    {
      id: "linkedin-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:linked[_-]?in)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{14})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "linked-in",
        "linked_in",
        "linkedin"
      ]
    },
    {
      id: "linkedin-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:linked[_-]?in)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "linked-in",
        "linked_in",
        "linkedin"
      ]
    },
    {
      id: "lob-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:lob)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}((live|test)_[a-f0-9]{35})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "live_",
        "test_"
      ]
    },
    {
      id: "lob-pub-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:lob)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}((test|live)_pub_[a-f0-9]{31})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "_pub",
        "live_pub",
        "test_pub"
      ]
    },
    {
      id: "looker-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:looker)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{20})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "looker"
      ]
    },
    {
      id: "looker-client-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:looker)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{24})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "looker"
      ]
    },
    {
      id: "mailchimp-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:MailchimpSDK.initialize|mailchimp)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{32}-us\\d\\d)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mailchimp"
      ]
    },
    {
      id: "mailgun-private-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:mailgun)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(key-[a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mailgun"
      ]
    },
    {
      id: "mailgun-pub-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:mailgun)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(pubkey-[a-f0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mailgun"
      ]
    },
    {
      id: "mailgun-signing-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:mailgun)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-h0-9]{32}-[a-h0-9]{8}-[a-h0-9]{8})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mailgun"
      ]
    },
    {
      id: "mapbox-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:mapbox)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(pk\\.[a-z0-9]{60}\\.[a-z0-9]{22})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mapbox"
      ]
    },
    {
      id: "mattermost-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:mattermost)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{26})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "mattermost"
      ]
    },
    {
      id: "maxmind-license-key",
      regex: {
        source: `\\b([A-Za-z0-9]{6}_[A-Za-z0-9]{29}_mmk)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "_mmk"
      ]
    },
    {
      id: "messagebird-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:message[_-]?bird)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{25})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "message-bird",
        "message_bird",
        "messagebird"
      ]
    },
    {
      id: "messagebird-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:message[_-]?bird)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "message-bird",
        "message_bird",
        "messagebird"
      ]
    },
    {
      id: "microsoft-teams-webhook",
      regex: {
        source: "https://[a-z0-9]+\\.webhook\\.office\\.com/webhookb2/[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}/IncomingWebhook/[a-z0-9]{32}/[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}",
        flags: ""
      },
      keywords: [
        "incomingwebhook",
        "webhook.office.com",
        "webhookb2"
      ]
    },
    {
      id: "netlify-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:netlify)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{40,46})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "netlify"
      ]
    },
    {
      id: "new-relic-browser-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:new-relic|newrelic|new_relic)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(NRJS-[a-f0-9]{19})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "nrjs-"
      ]
    },
    {
      id: "new-relic-insert-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:new-relic|newrelic|new_relic)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(NRII-[a-z0-9-]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "nrii-"
      ]
    },
    {
      id: "new-relic-user-api-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:new-relic|newrelic|new_relic)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "new-relic",
        "new_relic",
        "newrelic"
      ]
    },
    {
      id: "new-relic-user-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:new-relic|newrelic|new_relic)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(NRAK-[a-z0-9]{27})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "nrak"
      ]
    },
    {
      id: "notion-api-token",
      regex: {
        source: `\\b(ntn_[0-9]{11}[A-Za-z0-9]{32}[A-Za-z0-9]{3})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "ntn_"
      ]
    },
    {
      id: "npm-access-token",
      regex: {
        source: `\\b(npm_[a-z0-9]{36})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "npm_"
      ]
    },
    {
      id: "nuget-config-password",
      regex: {
        source: "<add key=\\\"(?:(?:ClearText)?Password)\\\"\\s*value=\\\"(.{8,})\\\"\\s*/>",
        flags: "i"
      },
      path: {
        source: "nuget\\.config$",
        flags: "i"
      },
      entropy: 1,
      keywords: [
        "<add key="
      ],
      allowlists: [
        {
          regexes: [
            {
              source: "33f!!lloppa",
              flags: ""
            },
            {
              source: "hal\\+9ooo_da!sY",
              flags: ""
            },
            {
              source: "^\\%\\S.*\\%$",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "nytimes-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:nytimes|new-york-times,|newyorktimes)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9=_\\-]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "new-york-times",
        "newyorktimes",
        "nytimes"
      ]
    },
    {
      id: "octopus-deploy-api-key",
      regex: {
        source: `\\b(API-[A-Z0-9]{26})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "api-"
      ]
    },
    {
      id: "okta-access-token",
      regex: {
        source: `[\\w.-]{0,100}?(?:(?:(?:[Oo]kta|OKTA))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3})(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(00[\\w=\\-]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "okta"
      ]
    },
    {
      id: "openai-api-key",
      regex: {
        source: `\\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})\\b|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "t3blbkfj"
      ]
    },
    {
      id: "openshift-user-token",
      regex: {
        source: "\\b(sha256~[\\w-]{43})(?:[^\\w-]|$)",
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "sha256~"
      ]
    },
    {
      id: "perplexity-api-key",
      regex: {
        source: `\\b(pplx-[a-zA-Z0-9]{48})(?:[\\x60'"\\s;]|\\\\[nr]|$|\\b)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "pplx-"
      ]
    },
    {
      id: "plaid-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:plaid)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(access-(?:sandbox|development|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "plaid"
      ]
    },
    {
      id: "plaid-client-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:plaid)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{24})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3.5,
      keywords: [
        "plaid"
      ]
    },
    {
      id: "plaid-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:plaid)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{30})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3.5,
      keywords: [
        "plaid"
      ]
    },
    {
      id: "planetscale-api-token",
      regex: {
        source: `\\b(pscale_tkn_[\\w=\\.-]{32,64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "pscale_tkn_"
      ]
    },
    {
      id: "planetscale-oauth-token",
      regex: {
        source: `\\b(pscale_oauth_[\\w=\\.-]{32,64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "pscale_oauth_"
      ]
    },
    {
      id: "planetscale-password",
      regex: {
        source: `\\b(pscale_pw_[\\w=\\.-]{32,64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "pscale_pw_"
      ]
    },
    {
      id: "postman-api-token",
      regex: {
        source: `\\b(PMAK-[a-fA-F0-9]{24}\\-[a-fA-F0-9]{34})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "pmak-"
      ]
    },
    {
      id: "prefect-api-token",
      regex: {
        source: `\\b(pnu_[a-zA-Z0-9]{36})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "pnu_"
      ]
    },
    {
      id: "private-key",
      regex: {
        source: "-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\\s\\S-]{64,}?KEY(?: BLOCK)?-----",
        flags: "i"
      },
      keywords: [
        "-----begin"
      ]
    },
    {
      id: "privateai-api-token",
      regex: {
        source: `[\\w.-]{0,100}?(?:(?:[pP][rR][iI][vV][aA][tT][eE][_-]?[aA][iI])(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3})(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{32})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "private-ai",
        "private_ai",
        "privateai"
      ]
    },
    {
      id: "pulumi-api-token",
      regex: {
        source: `\\b(pul-[a-f0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "pul-"
      ]
    },
    {
      id: "pypi-upload-token",
      regex: {
        source: "pypi-AgEIcHlwaS5vcmc[\\w-]{50,1000}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "pypi-ageichlwas5vcmc"
      ]
    },
    {
      id: "rapidapi-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:rapidapi)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9_-]{50})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "rapidapi"
      ]
    },
    {
      id: "readme-api-token",
      regex: {
        source: `\\b(rdme_[a-z0-9]{70})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "rdme_"
      ]
    },
    {
      id: "rubygems-api-token",
      regex: {
        source: `\\b(rubygems_[a-f0-9]{48})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "rubygems_"
      ]
    },
    {
      id: "scalingo-api-token",
      regex: {
        source: `\\b(tk-us-[\\w-]{48})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "tk-us-"
      ]
    },
    {
      id: "sendbird-access-id",
      regex: {
        source: `[\\w.-]{0,50}?(?:sendbird)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "sendbird"
      ]
    },
    {
      id: "sendbird-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:sendbird)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "sendbird"
      ]
    },
    {
      id: "sendgrid-api-token",
      regex: {
        source: `\\b(SG\\.[a-zA-Z0-9=_\\-\\.]{66})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "sg."
      ]
    },
    {
      id: "sendinblue-api-token",
      regex: {
        source: `\\b(xkeysib-[a-f0-9]{64}\\-[a-zA-Z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "xkeysib-"
      ]
    },
    {
      id: "sentry-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:sentry)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "sentry"
      ]
    },
    {
      id: "sentry-org-token",
      regex: {
        source: "\\bsntrys_eyJpYXQiO[a-zA-Z0-9+/]{10,200}(?:LCJyZWdpb25fdXJs|InJlZ2lvbl91cmwi|cmVnaW9uX3VybCI6)[a-zA-Z0-9+/]{10,200}={0,2}_[a-zA-Z0-9+/]{43}(?:[^a-zA-Z0-9+/]|$)",
        flags: ""
      },
      entropy: 4.5,
      keywords: [
        "sntrys_eyjpyxqio"
      ]
    },
    {
      id: "sentry-user-token",
      regex: {
        source: `\\b(sntryu_[a-f0-9]{64})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "sntryu_"
      ]
    },
    {
      id: "settlemint-application-access-token",
      regex: {
        source: `\\b(sm_aat_[a-zA-Z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sm_aat"
      ]
    },
    {
      id: "settlemint-personal-access-token",
      regex: {
        source: `\\b(sm_pat_[a-zA-Z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sm_pat"
      ]
    },
    {
      id: "settlemint-service-access-token",
      regex: {
        source: `\\b(sm_sat_[a-zA-Z0-9]{16})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sm_sat"
      ]
    },
    {
      id: "shippo-api-token",
      regex: {
        source: `\\b(shippo_(?:live|test)_[a-fA-F0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "shippo_"
      ]
    },
    {
      id: "shopify-access-token",
      regex: {
        source: "shpat_[a-fA-F0-9]{32}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "shpat_"
      ]
    },
    {
      id: "shopify-custom-access-token",
      regex: {
        source: "shpca_[a-fA-F0-9]{32}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "shpca_"
      ]
    },
    {
      id: "shopify-private-app-access-token",
      regex: {
        source: "shppa_[a-fA-F0-9]{32}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "shppa_"
      ]
    },
    {
      id: "shopify-shared-secret",
      regex: {
        source: "shpss_[a-fA-F0-9]{32}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "shpss_"
      ]
    },
    {
      id: "sidekiq-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:BUNDLE_ENTERPRISE__CONTRIBSYS__COM|BUNDLE_GEMS__CONTRIBSYS__COM)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-f0-9]{8}:[a-f0-9]{8})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "bundle_enterprise__contribsys__com",
        "bundle_gems__contribsys__com"
      ]
    },
    {
      id: "sidekiq-sensitive-url",
      regex: {
        source: "\\bhttps?://([a-f0-9]{8}:[a-f0-9]{8})@(?:gems.contribsys.com|enterprise.contribsys.com)(?:[\\/|\\#|\\?|:]|$)",
        flags: "i"
      },
      keywords: [
        "enterprise.contribsys.com",
        "gems.contribsys.com"
      ]
    },
    {
      id: "slack-app-token",
      regex: {
        source: "xapp-\\d-[A-Z0-9]+-\\d+-[a-z0-9]+",
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "xapp"
      ]
    },
    {
      id: "slack-bot-token",
      regex: {
        source: "xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "xoxb"
      ]
    },
    {
      id: "slack-config-access-token",
      regex: {
        source: "xoxe.xox[bp]-\\d-[A-Z0-9]{163,166}",
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "xoxe.xoxb-",
        "xoxe.xoxp-"
      ]
    },
    {
      id: "slack-config-refresh-token",
      regex: {
        source: "xoxe-\\d-[A-Z0-9]{146}",
        flags: "i"
      },
      entropy: 2,
      keywords: [
        "xoxe-"
      ]
    },
    {
      id: "slack-legacy-bot-token",
      regex: {
        source: "xoxb-[0-9]{8,14}-[a-zA-Z0-9]{18,26}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "xoxb"
      ]
    },
    {
      id: "slack-legacy-token",
      regex: {
        source: "xox[os]-\\d+-\\d+-\\d+-[a-fA-F\\d]+",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "xoxo",
        "xoxs"
      ]
    },
    {
      id: "slack-legacy-workspace-token",
      regex: {
        source: "xox[ar]-(?:\\d-)?[0-9a-zA-Z]{8,48}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "xoxa",
        "xoxr"
      ]
    },
    {
      id: "slack-user-token",
      regex: {
        source: "xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}",
        flags: ""
      },
      entropy: 2,
      keywords: [
        "xoxe-",
        "xoxp-"
      ]
    },
    {
      id: "slack-webhook-url",
      regex: {
        source: "(?:https?://)?hooks.slack.com/(?:services|workflows|triggers)/[A-Za-z0-9+/]{43,56}",
        flags: ""
      },
      keywords: [
        "hooks.slack.com"
      ]
    },
    {
      id: "snyk-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:snyk[_.-]?(?:(?:api|oauth)[_.-]?)?(?:key|token))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "snyk"
      ]
    },
    {
      id: "sonar-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:sonar[_.-]?(login|token))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}((?:squ_|sqp_|sqa_)?[a-z0-9=_\\-]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      secretGroup: 2,
      keywords: [
        "sonar"
      ]
    },
    {
      id: "sourcegraph-access-token",
      regex: {
        source: `\\b(\\b(sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|[a-fA-F0-9]{40})\\b)(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      entropy: 3,
      keywords: [
        "sgp_",
        "sourcegraph"
      ]
    },
    {
      id: "square-access-token",
      regex: {
        source: `\\b((?:EAAA|sq0atp-)[\\w-]{22,60})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "eaaa",
        "sq0atp-"
      ]
    },
    {
      id: "squarespace-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:squarespace)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "squarespace"
      ]
    },
    {
      id: "stripe-access-token",
      regex: {
        source: `\\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 2,
      keywords: [
        "rk_live",
        "rk_prod",
        "rk_test",
        "sk_live",
        "sk_prod",
        "sk_test"
      ]
    },
    {
      id: "sumologic-access-id",
      regex: {
        source: `[\\w.-]{0,100}?(?:(?:(?:[Ss]umo|SUMO))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3})(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(su[a-zA-Z0-9]{12})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sumo"
      ]
    },
    {
      id: "sumologic-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:(?:[Ss]umo|SUMO))(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-zA-Z0-9]{64})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)`,
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sumo"
      ]
    },
    {
      id: "telegram-bot-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:[tT][eE][lL][eE][gG][rR])(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9]{5,16}:(?:A)[a-zA-Z0-9_\\-]{34})(?:[\\x60'"\\s;]|\\\\[nNrR]|$)`,
        flags: ""
      },
      keywords: [
        "telegr"
      ]
    },
    {
      id: "travisci-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:travis)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{22})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "travis"
      ]
    },
    {
      id: "twilio-api-key",
      regex: {
        source: "SK[0-9a-fA-F]{32}",
        flags: ""
      },
      entropy: 3,
      keywords: [
        "sk"
      ]
    },
    {
      id: "twitch-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitch)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{30})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitch"
      ]
    },
    {
      id: "twitter-access-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{45})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitter"
      ]
    },
    {
      id: "twitter-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([0-9]{15,25}-[a-zA-Z0-9]{20,40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitter"
      ]
    },
    {
      id: "twitter-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{25})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitter"
      ]
    },
    {
      id: "twitter-api-secret",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{50})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitter"
      ]
    },
    {
      id: "twitter-bearer-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:twitter)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(A{22}[a-zA-Z0-9%]{80,100})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "twitter"
      ]
    },
    {
      id: "typeform-api-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:typeform)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(tfp_[a-z0-9\\-_\\.=]{59})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "tfp_"
      ]
    },
    {
      id: "vault-batch-token",
      regex: {
        source: `\\b(hvb\\.[\\w-]{138,300})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 4,
      keywords: [
        "hvb."
      ]
    },
    {
      id: "vault-service-token",
      regex: {
        source: `\\b((?:hvs\\.[\\w-]{90,120}|s\\.(?:[a-zA-Z0-9]{24})))(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: ""
      },
      entropy: 3.5,
      keywords: [
        "hvs.",
        "s."
      ],
      allowlists: [
        {
          regexes: [
            {
              source: "s\\.[A-Za-z]{24}",
              flags: ""
            }
          ]
        }
      ]
    },
    {
      id: "yandex-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:yandex)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(t1\\.[A-Z0-9a-z_-]+[=]{0,2}\\.[A-Z0-9a-z_-]{86}[=]{0,2})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "yandex"
      ]
    },
    {
      id: "yandex-api-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:yandex)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(AQVN[A-Za-z0-9_\\-]{35,38})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "yandex"
      ]
    },
    {
      id: "yandex-aws-access-token",
      regex: {
        source: `[\\w.-]{0,50}?(?:yandex)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}(YC[a-zA-Z0-9_\\-]{38})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "yandex"
      ]
    },
    {
      id: "zendesk-secret-key",
      regex: {
        source: `[\\w.-]{0,50}?(?:zendesk)(?:[ \\t\\w.-]{0,20})[\\s'"]{0,3}(?:=|>|:{1,3}=|\\|\\||:|=>|\\?=|,)[\\x60'"\\s=]{0,5}([a-z0-9]{40})(?:[\\x60'"\\s;]|\\\\[nr]|$)`,
        flags: "i"
      },
      keywords: [
        "zendesk"
      ]
    }
  ]
};

// src/types.ts
var RULE_EXPOSURE_KIND_OVERRIDES = {
  "private-key": "pem_key",
  jwt: "jwt",
  "jwt-base64": "jwt",
  "curl-auth-header": "auth_header",
  "twitter-bearer-token": "auth_header",
  "curl-auth-user": "cli_basic_auth",
  "generic-api-key": "kv_secret",
  "hashicorp-tf-password": "kv_secret",
  "nuget-config-password": "kv_secret",
  "kubernetes-secret-yaml": "kv_secret"
};
function exposureKindForRule(ruleId) {
  const exact = RULE_EXPOSURE_KIND_OVERRIDES[ruleId];
  if (exact !== undefined)
    return exact;
  if (ruleId.includes("password"))
    return "kv_secret";
  return "prefixed_key";
}
var JS_REGEX_ADAPTER = {
  compile(source, flags) {
    const cleanFlags = flags.replace(/[gy]/g, "");
    const testRe = new RegExp(source, cleanFlags);
    const globalRe = new RegExp(source, `${cleanFlags}g`);
    return {
      test(input) {
        return testRe.test(input);
      },
      matchAll(input) {
        globalRe.lastIndex = 0;
        const out = [];
        let m;
        while ((m = globalRe.exec(input)) !== null) {
          const text = m[0];
          const groups = [];
          for (let i = 1;i < m.length; i += 1) {
            groups.push(m[i]);
          }
          out.push({ index: m.index, text, groups });
          if (text.length === 0) {
            globalRe.lastIndex += 1;
          }
        }
        return out;
      }
    };
  }
};

// src/engine.ts
var GITLEAKS_ALLOW_MARKER = "gitleaks:allow";
var DEFAULT_MAX_INPUT_CHARS = 256000;
var DEFAULT_DECODE_DEPTH = 1;
function lineBoundsAt(text, index) {
  let start = index;
  while (start > 0 && text.charCodeAt(start - 1) !== 10)
    start -= 1;
  let end = index;
  while (end < text.length && text.charCodeAt(end) !== 10)
    end += 1;
  return [start, end];
}
function extractSecretFromMatch(match, trimmedText, secretGroup) {
  let secret = trimmedText;
  if (match.groups.length > 0) {
    if (secretGroup > 0) {
      const candidate = match.groups[secretGroup - 1];
      if (candidate !== undefined && candidate.length > 0) {
        secret = candidate;
      }
    } else {
      for (let i = 0;i < match.groups.length; i += 1) {
        const candidate = match.groups[i];
        if (candidate !== undefined && candidate.length > 0) {
          secret = candidate;
          break;
        }
      }
    }
  }
  const relOffset = trimmedText.indexOf(secret);
  const secretStart = relOffset >= 0 ? match.index + relOffset : match.index;
  return {
    secret,
    secretStart,
    secretEnd: secretStart + secret.length
  };
}
function trimMatchNewlines(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) === 10)
    start += 1;
  while (end > start && raw.charCodeAt(end - 1) === 10)
    end -= 1;
  return [raw.slice(start, end), start];
}
function rulePriority(finding) {
  if (finding.ruleId === "generic-api-key")
    return 1;
  return 2;
}
function deduplicateFindings(findings) {
  if (findings.length <= 1)
    return [...findings];
  const sorted = [...findings].sort((a, b) => a.secretStart - b.secretStart || rulePriority(b) - rulePriority(a) || b.secretEnd - b.secretStart - (a.secretEnd - a.secretStart));
  const kept = [];
  for (let i = 0;i < sorted.length; i += 1) {
    const curr = sorted[i];
    const duplicate = kept.some((prev) => prev.secretStart === curr.secretStart && prev.secretEnd === curr.secretEnd && (prev.ruleId === curr.ruleId || rulePriority(prev) >= rulePriority(curr)));
    if (!duplicate)
      kept.push(curr);
  }
  return kept;
}
function matchesCustomAllowlist(secret, regexes) {
  if (!regexes || regexes.length === 0)
    return false;
  for (let i = 0;i < regexes.length; i += 1) {
    if (regexes[i].test(secret))
      return true;
  }
  return false;
}
function createScanner(config = {}) {
  const catalog = config.catalog ?? DEFAULT_CATALOG;
  const adapter = config.regexAdapter ?? JS_REGEX_ADAPTER;
  const defaultDecodeDepth = config.decodeDepth ?? DEFAULT_DECODE_DEPTH;
  const defaultMaxChars = config.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  const defaultIgnoreAllow = config.ignoreGitleaksAllow ?? false;
  const globalAllowlists = prepareAllowlists(catalog.globalAllowlists, adapter);
  const preparedRules = [];
  const keywordToRules = new Map;
  const alwaysRunRuleIndices = [];
  for (let idx = 0;idx < catalog.rules.length; idx += 1) {
    const raw = catalog.rules[idx];
    preparedRules.push({
      id: raw.id,
      regex: adapter.compile(raw.regex.source, raw.regex.flags),
      path: raw.path ? adapter.compile(raw.path.source, raw.path.flags) : null,
      entropy: raw.entropy ?? 0,
      secretGroup: raw.secretGroup ?? 0,
      allowlists: prepareAllowlists(raw.allowlists, adapter)
    });
    if (raw.keywords.length === 0) {
      alwaysRunRuleIndices.push(idx);
    } else {
      for (let k = 0;k < raw.keywords.length; k += 1) {
        const kw = raw.keywords[k];
        const list = keywordToRules.get(kw);
        if (list)
          list.push(idx);
        else
          keywordToRules.set(kw, [idx]);
      }
    }
  }
  const uniqueKeywords = [...keywordToRules.keys()];
  const keywordRuleTable = uniqueKeywords.map((k) => keywordToRules.get(k));
  const prefilter = new AhoCorasick(uniqueKeywords);
  function evaluateRule(rule, text, ctx, out) {
    if (rule.path !== null) {
      if (!ctx.filePath || !rule.path.test(ctx.filePath))
        return;
    }
    if (isPathAllowed(ctx.filePath, rule.allowlists))
      return;
    const matches = rule.regex.matchAll(text);
    for (let i = 0;i < matches.length; i += 1) {
      const m = matches[i];
      const [trimmed, leadTrim] = trimMatchNewlines(m.text);
      if (!trimmed)
        continue;
      const startIndex = m.index + leadTrim;
      const endIndex = startIndex + trimmed.length;
      const [lineStart, lineEnd] = lineBoundsAt(text, startIndex);
      const line = ctx.origLine ?? text.slice(lineStart, lineEnd);
      if (!ctx.ignoreGitleaksAllow && line.includes(GITLEAKS_ALLOW_MARKER)) {
        continue;
      }
      const extracted = extractSecretFromMatch({ ...m, index: startIndex }, trimmed, rule.secretGroup);
      const entropy = shannonEntropy(extracted.secret);
      if (rule.entropy > 0 && entropy <= rule.entropy)
        continue;
      const allowInput = {
        filePath: ctx.filePath,
        secret: extracted.secret,
        match: trimmed,
        line
      };
      if (isFindingAllowed(allowInput, globalAllowlists))
        continue;
      if (isFindingAllowed(allowInput, rule.allowlists))
        continue;
      if (matchesCustomAllowlist(extracted.secret, ctx.allowlistRegexes)) {
        continue;
      }
      const finding = {
        ruleId: rule.id,
        exposureKind: exposureKindForRule(rule.id),
        secret: extracted.secret,
        match: trimmed,
        line,
        startIndex: ctx.origSpan ? ctx.origSpan[0] : startIndex,
        endIndex: ctx.origSpan ? ctx.origSpan[1] : endIndex,
        secretStart: ctx.origSpan ? ctx.origSpan[0] : extracted.secretStart,
        secretEnd: ctx.origSpan ? ctx.origSpan[1] : extracted.secretEnd,
        entropy,
        ...ctx.decodedFrom ? { decodedFrom: ctx.decodedFrom } : {}
      };
      if (ctx.filterFinding && !ctx.filterFinding(finding))
        continue;
      out.push(finding);
    }
  }
  function scanPass(text, ctx, out) {
    if (text.length === 0)
      return;
    const matchedKwIds = prefilter.matchAllUnique(text.toLowerCase());
    const candidateRules = new Set(alwaysRunRuleIndices);
    for (const kwId of matchedKwIds) {
      const indices = keywordRuleTable[kwId];
      for (let i = 0;i < indices.length; i += 1) {
        candidateRules.add(indices[i]);
      }
    }
    for (const ruleIdx of candidateRules) {
      evaluateRule(preparedRules[ruleIdx], text, ctx, out);
    }
  }
  function scan(rawText, options = {}) {
    if (!rawText)
      return [];
    const filePath = options.filePath;
    if (isPathAllowed(filePath, globalAllowlists))
      return [];
    const maxChars = options.maxInputChars ?? defaultMaxChars;
    const text = rawText.length > maxChars ? rawText.slice(0, maxChars) : rawText;
    const decodeDepth = options.decodeDepth ?? defaultDecodeDepth;
    const ignoreGitleaksAllow = options.ignoreGitleaksAllow ?? defaultIgnoreAllow;
    const allowlistRegexes = options.allowlistRegexes ?? config.allowlistRegexes;
    const filterFinding = options.filterFinding ?? config.filterFinding;
    const findings = [];
    scanPass(text, {
      filePath,
      ignoreGitleaksAllow,
      allowlistRegexes,
      filterFinding,
      decodedFrom: undefined,
      origSpan: undefined,
      origLine: undefined
    }, findings);
    if (decodeDepth > 0) {
      const segments = extractDecodedSegments(text);
      for (let i = 0;i < segments.length; i += 1) {
        const seg = segments[i];
        const [lineStart, lineEnd] = lineBoundsAt(text, seg.origStart);
        scanPass(seg.decoded, {
          filePath,
          ignoreGitleaksAllow,
          allowlistRegexes,
          filterFinding,
          decodedFrom: seg.kind,
          origSpan: [seg.origStart, seg.origEnd],
          origLine: text.slice(lineStart, lineEnd)
        }, findings);
      }
    }
    return deduplicateFindings(findings);
  }
  function redact(rawText, options = {}) {
    const findings = scan(rawText, options);
    if (findings.length === 0) {
      return { text: rawText, findings, redacted: false };
    }
    const replacement = options.replacement ?? "[REDACTED]";
    const spans = findings.map((f) => ({
      start: f.secretStart,
      end: f.secretEnd,
      value: typeof replacement === "function" ? replacement(f) : replacement
    })).sort((a, b) => a.start - b.start || b.end - a.end);
    let result = "";
    let cursor = 0;
    for (let i = 0;i < spans.length; i += 1) {
      const span = spans[i];
      if (span.start < cursor)
        continue;
      result += rawText.slice(cursor, span.start) + span.value;
      cursor = span.end;
    }
    result += rawText.slice(cursor);
    return { text: result, findings, redacted: result !== rawText };
  }
  return { catalog, scan, redact };
}
var defaultScanner = null;
function getDefaultScanner() {
  if (defaultScanner === null) {
    defaultScanner = createScanner();
  }
  return defaultScanner;
}
function scan(text, options) {
  return getDefaultScanner().scan(text, options);
}
function redact(text, options) {
  return getDefaultScanner().redact(text, options);
}
export {
  AhoCorasick,
  DEFAULT_CATALOG,
  JS_REGEX_ADAPTER,
  createScanner,
  exposureKindForRule,
  extractDecodedSegments,
  redact,
  scan,
  shannonEntropy
};
