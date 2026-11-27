/**
 * Context Meter UI Sidecar backend for Google Antigravity.
 *
 * Read-only observer of:
 * 1) Local conversation transcripts:
 *      <appData>/brain/<conversationId>/.system_generated/logs/transcript.jsonl
 * 2) Official Antigravity CLI quota readout (`agy -p "/usage" --output-format json`),
 *    cached in memory to avoid unnecessary backend refreshes.
 */
import { execFile } from 'node:child_process';
import { existsSync, openSync, readSync, closeSync, readFileSync, readdirSync, statSync, watchFile } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ID_RE = /^[0-9a-f-]{8,64}$/i;
const CACHE_MAX = 64;
const QUOTA_TTL_MS = 60_000;

const transcriptCache = new Map(); // path -> { mtimeMs, size, parsed }
let quotaCache = null;             // { fetchedAtMs, payload }
let quotaInFlight = null;          // Promise

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function findAgyBinary() {
  const home = homedir();
  const candidates = [
    process.env.AGY_BIN,
    join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return 'agy';
}

function execAgyUsage() {
  const bin = findAgyBinary();
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      ['-p', '/usage', '--output-format', 'json'],
      {
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          PATH: `${join(homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || '/usr/bin:/bin'}`,
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(parsed);
        } catch (parseErr) {
          reject(new Error(`Invalid JSON from agy /usage: ${parseErr.message}`));
        }
      }
    );
  });
}

async function getQuotaData(force = false) {
  const now = Date.now();
  if (!force && quotaCache && now - quotaCache.fetchedAtMs < QUOTA_TTL_MS) {
    return quotaCache.payload;
  }
  if (quotaInFlight) return quotaInFlight;

  quotaInFlight = (async () => {
    try {
      const raw = await execAgyUsage();
      const rawGroups = raw?.command?.data?.groups;
      if (!Array.isArray(rawGroups)) {
        throw new Error(raw?.error || 'Данные квоты не найдены в ответе agy /usage');
      }

      const groups = rawGroups.map((g) => {
        const buckets = Array.isArray(g.buckets) ? g.buckets : [];
        const normBuckets = buckets.map((b) => {
          const frac = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null;
          const pct = frac !== null ? Math.round(frac * 1000) / 10 : null;
          const resetIso = b.reset_time && !String(b.reset_time).startsWith('1970-') ? b.reset_time : null;
          return {
            id: b.id || '',
            name: b.name || '',
            window: b.window || '',
            description: b.description || '',
            remainingFraction: frac,
            remainingPct: pct,
            resetTime: resetIso,
          };
        });
        return {
          name: g.name || 'Models',
          description: g.description || '',
          weekly: normBuckets.find((b) => b.window === 'weekly' || /weekly/i.test(b.name)) || null,
          fiveHour: normBuckets.find((b) => b.window === '5h' || /hour|5h/i.test(b.name)) || null,
          buckets: normBuckets,
        };
      });

      const payload = {
        ok: true,
        fetchedAt: new Date().toISOString(),
        groups,
      };
      quotaCache = { fetchedAtMs: Date.now(), payload };
      return payload;
    } catch (err) {
      if (quotaCache) {
        return { ...quotaCache.payload, stale: true, warning: err.message };
      }
      return { ok: false, error: err.message, groups: [] };
    } finally {
      quotaInFlight = null;
    }
  })();

  return quotaInFlight;
}

function findAppDataDirs() {
  const dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    for (let d = dataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue;
      const appData = dirname(d);
      if (existsSync(join(appData, 'brain'))) return [appData];
    }
  }
  const root = join(homedir(), '.gemini');
  const preferred = join(root, 'antigravity');
  const others = safeReaddir(root)
    .sort()
    .map((name) => join(root, name))
    .filter((p) => p !== preferred && existsSync(join(p, 'brain')));
  return existsSync(join(preferred, 'brain')) ? [preferred, ...others] : others;
}

function findTranscriptPath(convId) {
  if (!convId || !ID_RE.test(convId)) return null;
  for (const appData of findAppDataDirs()) {
    const p = join(appData, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(p)) return p;
  }
  return null;
}

function inferModelLimit(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('claude')) return 200_000;
  if (m.includes('2m')) return 2_097_152;
  return 1_048_576; // Gemini 1M context window
}

function formatModelName(model) {
  if (!model) return 'Неизвестно';
  return String(model)
    .split('-')
    .map((part, idx, arr) => {
      if (idx === arr.length - 1 && ['low', 'medium', 'high', 'xhigh', 'max', 'minimal'].includes(part.toLowerCase())) {
        return `(${part[0].toUpperCase()}${part.slice(1)})`;
      }
      return part ? part[0].toUpperCase() + part.slice(1) : part;
    })
    .join(' ');
}

function extractFallbackTitle(rawUserText) {
  if (!rawUserText) return '';
  const match = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(rawUserText);
  const clean = (match ? match[1] : rawUserText).replace(/\s+/g, ' ').trim();
  return clean.length > 64 ? clean.slice(0, 61) + '…' : clean;
}

function cleanArgStr(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/^"+|"+$/g, '').trim();
}

function summarizeToolCall(tc) {
  const name = tc?.name || 'tool';
  const args = tc?.args || {};
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file') {
    const p = cleanArgStr(args.Path || args.path);
    return p ? `${name}(${basename(p)})` : name;
  }
  if (name === 'run_command') {
    const label = cleanArgStr(args.toolSummary || args.CommandLine || '');
    const short = label.length > 26 ? label.slice(0, 24) + '…' : label;
    return short ? `cmd: ${short}` : 'run_command';
  }
  if (name === 'search_web') {
    const q = cleanArgStr(args.query);
    const short = q.length > 22 ? q.slice(0, 20) + '…' : q;
    return short ? `web: ${short}` : 'search_web';
  }
  if (name === 'invoke_subagent') {
    const r = cleanArgStr(args.Role || args.TypeName);
    return r ? `subagent(${r})` : 'invoke_subagent';
  }
  if (name === 'call_mcp_tool') {
    const s = cleanArgStr(args.ServerName);
    const t = cleanArgStr(args.ToolName);
    return s && t ? `mcp:${s}/${t}` : 'mcp_tool';
  }
  return name;
}

export function parseTranscriptFile(filePath) {
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return null;
  }
  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.parsed;
  }

  let raw = '';
  try {
    raw = readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }

  const lines = raw.split('\n');
  const steps = [];
  let firstUserChars = null;
  let fallbackTitle = '';
  let userTurns = 0;
  let totalToolCalls = 0;
  let subagentLaunches = 0;
  let lastStepAt = '';
  let lastStepType = '';
  let totalStepsCount = 0;
  let sawUserSinceLastModel = false;
  let prevDetailedTools = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    totalStepsCount += 1;
    if (obj.created_at) lastStepAt = obj.created_at;
    if (obj.type) lastStepType = obj.type;

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      sawUserSinceLastModel = true;
      const content = typeof obj.content === 'string' ? obj.content : '';
      if (firstUserChars === null) {
        firstUserChars = content.length;
        fallbackTitle = extractFallbackTitle(content);
      }
    }

    if (typeof obj.input_tokens === 'number' || typeof obj.cache_read_tokens === 'number') {
      const inputTokens = Number(obj.input_tokens || 0);
      const cacheReadTokens = Number(obj.cache_read_tokens || 0);
      const outputTokens = Number(obj.output_tokens || 0);
      const promptTokens = inputTokens + cacheReadTokens;
      const totalContext = promptTokens + outputTokens;
      const rawToolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      const tools = rawToolCalls.map((t) => t?.name).filter(Boolean);
      const detailedTools = rawToolCalls.map(summarizeToolCall).filter(Boolean);

      totalToolCalls += tools.length;
      for (const t of tools) {
        if (t === 'invoke_subagent') subagentLaunches += 1;
      }

      const prev = steps.length > 0 ? steps[steps.length - 1] : null;
      const compacted = Boolean(
        prev &&
          totalContext < prev.totalContext * 0.68 &&
          prev.totalContext - totalContext > 8_000
      );

      let cause = '';
      if (!prev) {
        cause = 'Старт чата + сообщение';
      } else if (prevDetailedTools.length > 0) {
        const uniq = [...new Set(prevDetailedTools)];
        cause = uniq.slice(0, 2).join(', ') + (uniq.length > 2 ? ` +${uniq.length - 2}` : '');
      } else if (sawUserSinceLastModel) {
        cause = 'Сообщение / вложение пользователя';
      } else {
        cause = 'Ответ модели';
      }

      steps.push({
        index: steps.length + 1,
        stepIndex: obj.step_index ?? totalStepsCount - 1,
        createdAt: obj.created_at || '',
        model: obj.model || '',
        inputTokens,
        cacheReadTokens,
        outputTokens,
        promptTokens,
        totalContext,
        deltaTokens: prev ? totalContext - prev.totalContext : totalContext,
        tools,
        cause,
        compacted,
      });

      prevDetailedTools = detailedTools;
      sawUserSinceLastModel = false;
    }
  }

  const first = steps[0] || null;
  const latest = steps[steps.length - 1] || null;
  const currentContextTokens = latest ? latest.totalContext : 0;
  const currentPromptTokens = latest ? latest.promptTokens : 0;
  const model = latest?.model || first?.model || '';
  const modelLimit = inferModelLimit(model);

  const firstUserEstTokens = first
    ? Math.min(first.promptTokens, Math.round((firstUserChars || 0) / 3.8))
    : 0;
  const rawOverhead = first ? Math.max(0, first.promptTokens - firstUserEstTokens) : 0;
  const systemOverheadTokens = Math.min(currentContextTokens, rawOverhead);
  const conversationTokens = Math.max(0, currentContextTokens - systemOverheadTokens);

  const cacheHitPct =
    latest && latest.promptTokens > 0
      ? Math.round((latest.cacheReadTokens / latest.promptTokens) * 1000) / 10
      : 0;

  let cumulativeInput = 0;
  let cumulativeCached = 0;
  let cumulativeOutput = 0;
  let peakContextTokens = 0;
  let compactionsCount = 0;

  for (const s of steps) {
    cumulativeInput += s.inputTokens;
    cumulativeCached += s.cacheReadTokens;
    cumulativeOutput += s.outputTokens;
    if (s.totalContext > peakContextTokens) peakContextTokens = s.totalContext;
    if (s.compacted) compactionsCount += 1;
  }

  // Top heaviest context spikes (excluding non-shrinkable system baseline on step #1)
  const topSpikes = steps
    .map((s) => {
      const netDelta = s.index === 1 ? Math.max(0, s.totalContext - rawOverhead) : s.deltaTokens;
      return {
        index: s.index,
        createdAt: s.createdAt,
        deltaTokens: netDelta,
        totalContext: s.totalContext,
        cause: s.cause,
      };
    })
    .filter((s) => s.deltaTokens >= 500)
    .sort((a, b) => b.deltaTokens - a.deltaTokens)
    .slice(0, 4);

  const parsed = {
    etag: `${st.mtimeMs}:${st.size}`,
    updatedAtMs: st.mtimeMs,
    fallbackTitle,
    model,
    modelDisplay: formatModelName(model),
    modelLimit,
    currentContextTokens,
    currentPromptTokens,
    latestInputTokens: latest ? latest.inputTokens : 0,
    latestCachedTokens: latest ? latest.cacheReadTokens : 0,
    latestOutputTokens: latest ? latest.outputTokens : 0,
    systemOverheadTokens,
    conversationTokens,
    cacheHitPct,
    peakContextTokens,
    compactionsCount,
    userTurns,
    modelCalls: steps.length,
    totalToolCalls,
    subagentLaunches,
    totalStepsCount,
    lastStepAt,
    lastStepType,
    cumulative: {
      uncachedInput: cumulativeInput,
      cachedInput: cumulativeCached,
      output: cumulativeOutput,
      totalProcessed: cumulativeInput + cumulativeCached + cumulativeOutput,
    },
    topSpikes,
    history: steps.slice(-60),
  };

  if (transcriptCache.size >= CACHE_MAX) {
    const oldestKey = transcriptCache.keys().next().value;
    transcriptCache.delete(oldestKey);
  }
  transcriptCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, parsed });
  return parsed;
}

function readQuickPreview(filePath) {
  try {
    const fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(2048);
    const bytes = readSync(fd, buf, 0, 2048, 0);
    closeSync(fd);
    const firstLine = buf.subarray(0, bytes).toString('utf-8').split('\n')[0] || '';
    const obj = JSON.parse(firstLine);
    if (obj?.type === 'USER_INPUT' && typeof obj.content === 'string') {
      return extractFallbackTitle(obj.content);
    }
  } catch {
    // ignore
  }
  return '';
}

function listDiskConversations(limit = 25) {
  const entries = [];
  for (const appData of findAppDataDirs()) {
    const brainDir = join(appData, 'brain');
    for (const name of safeReaddir(brainDir)) {
      if (!ID_RE.test(name)) continue;
      const tPath = join(brainDir, name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = statSync(tPath);
        entries.push({ id: name, tPath, mtimeMs: st.mtimeMs });
      } catch {
        // skip conversations without transcript
      }
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries.slice(0, limit);
}

async function callLsService(method, payload) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return null;
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function buildContextPayload(requestedConvId, clientEtag) {
  let convId = requestedConvId && ID_RE.test(requestedConvId) ? requestedConvId : '';
  if (!convId) {
    const recent = listDiskConversations(1);
    convId = recent[0]?.id || '';
  }
  if (!convId) {
    return { conversationId: null, empty: true };
  }

  const tPath = findTranscriptPath(convId);
  const lsMeta = await callLsService('GetConversation', { conversationId: convId });
  const convObj = lsMeta?.conversation || lsMeta || {};
  const title = convObj?.annotations?.title || convObj?.state?.summary || '';
  const runState = convObj?.state?.runState || '';

  if (!tPath) {
    return {
      conversationId: convId,
      title: title || `Чат ${convId.slice(0, 8)}`,
      runState,
      empty: true,
    };
  }

  const parsed = parseTranscriptFile(tPath);
  if (!parsed) {
    return {
      conversationId: convId,
      title: title || `Чат ${convId.slice(0, 8)}`,
      runState,
      empty: true,
    };
  }

  const combinedEtag = `${convId}|${parsed.etag}|${runState}|${title}`;
  if (clientEtag && clientEtag === combinedEtag) {
    return { conversationId: convId, unchanged: true, etag: combinedEtag };
  }

  return {
    conversationId: convId,
    title: title || parsed.fallbackTitle || `Чат ${convId.slice(0, 8)}`,
    runState,
    empty: false,
    ...parsed,
    etag: combinedEtag,
  };
}

async function buildConversationsList() {
  const disk = listDiskConversations(25);
  const lsList = await callLsService('ListConversations', { pageSize: 40, includeArchived: false });
  const lsMap = new Map();
  if (Array.isArray(lsList?.conversations)) {
    for (const c of lsList.conversations) {
      if (c?.id) lsMap.set(c.id, c);
    }
  }

  return {
    conversations: disk.map((d) => {
      const c = lsMap.get(d.id);
      const parsed = parseTranscriptFile(d.tPath);
      const title =
        c?.annotations?.title ||
        c?.state?.summary ||
        parsed?.fallbackTitle ||
        readQuickPreview(d.tPath) ||
        `Чат ${d.id.slice(0, 8)}`;
      return {
        id: d.id,
        title,
        runState: c?.state?.runState || '',
        updatedAtMs: d.mtimeMs,
        currentContextTokens: parsed?.currentContextTokens || 0,
        modelLimit: parsed?.modelLimit || 1_048_576,
      };
    }),
  };
}

// CLI self-test support (`node main.mjs --self-test <convId>`)
if (process.argv.includes('--self-test')) {
  const idx = process.argv.indexOf('--self-test');
  const testId = process.argv[idx + 1] || '';
  const [ctx, quota] = await Promise.all([
    buildContextPayload(testId, ''),
    getQuotaData(true),
  ]);
  console.log(JSON.stringify({ context: ctx, quota }, null, 2));
  process.exit(0);
}

// Auto-exit on backend file updates so Antigravity (`restart_policy: "always"`)
// immediately respawns with the latest code.
watchFile(__filename, { interval: 2000 }, (curr, prev) => {
  if (curr.mtimeMs !== prev.mtimeMs) {
    console.log('[context-meter] main.mjs updated, exiting for automatic restart');
    process.exit(0);
  }
});

const { SidecarApp } = await import('sidecar_sdk');
const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

app.api('/api/context', async (data) => {
  const targetId = data?.conversationId || app.config.conversationId || '';
  return await buildContextPayload(targetId, data?.etag || '');
}, 'POST');

app.api('/api/conversations', async () => {
  return await buildConversationsList();
}, 'POST');

app.api('/api/quota', async (data) => {
  return await getQuotaData(Boolean(data?.force));
}, 'POST');

await app.run();
