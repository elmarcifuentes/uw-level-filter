import 'dotenv/config';
import { readFileSync, writeFileSync } from 'fs';
import { getDarkPool, getOptionsFlow, getOptionsVolume, getGEXStrikes, getEtfTide } from './fetchData.js';
import { scoreLevel, classifyLevel, toPlainEnglish, gexContext, getConfidenceTier } from './scoreLevel.js';
import { loadCache, saveCache, etNow } from './cache.js';

const input = JSON.parse(
  readFileSync(new URL('../sample-levels.json', import.meta.url))
);

const { symbol, session, levels } = input;

console.log(`\n=== UW Level Scoring Tool ===`);
console.log(`Symbol: ${symbol}  |  Session: ${session}\n`);

// ── Cache check / fetch ────────────────────────────────────────────────────
const forceFresh = input.force_fresh ?? false;
const cached     = forceFresh ? null : loadCache(session);

let darkPoolData, flowData, optionsVolume, gexData, etfTideData;
let dataSource;

if (cached) {
  darkPoolData  = cached.dark_pool;
  flowData      = cached.flow_alerts;
  optionsVolume = cached.options_volume;
  gexData       = cached.gex_strike;
  etfTideData   = cached.etf_tide;
  dataSource    = `CACHED (fetched ${cached.fetched_at} ET)`;
} else {
  console.log('Fetching data from Unusual Whales API...\n');
  try {
    const delay = ms => new Promise(r => setTimeout(r, ms));
    darkPoolData  = await getDarkPool(symbol);     await delay(600);
    flowData      = await getOptionsFlow(symbol);  await delay(600);
    optionsVolume = await getOptionsVolume(symbol); await delay(600);
    gexData       = await getGEXStrikes(symbol);   await delay(600);
    etfTideData   = await getEtfTide(symbol);
  } catch (err) {
    console.error('API fetch failed:', err.message);
    process.exit(1);
  }
  const timestamp = etNow();
  saveCache(session, {
    fetched_at:     timestamp,
    session:        String(session).slice(0, 10),
    dark_pool:      darkPoolData,
    flow_alerts:    flowData,
    options_volume: optionsVolume,
    gex_strike:     gexData,
    etf_tide:       etfTideData,
  });
  dataSource = `FRESH (fetched ${timestamp} ET)`;
}

console.log(`Data source: ${dataSource}`);

// ── ETF Tide — session flow context (last 30 bars) ─────────────────────────
// API returns a 390-bar daily template (9:30–4:00 PM). Future bars are pre-populated
// with null values. Filter them before computing delta, otherwise at(-1) picks a null
// bar and the delta becomes a spurious large number (null→0 minus a real negative).
// Values are cumulative running totals per bar, not per-minute increments.
// Delta: last_valid_bar - bar_30_valid_bars_ago = true 30-min incremental flow.
const allTideBars   = etfTideData?.data ?? etfTideData ?? [];
const validTideBars = allTideBars.filter(b => b.net_call_premium !== null);
const tideNow       = validTideBars.at(-1)  ?? {};
const tide30Ago     = validTideBars.at(-31) ?? validTideBars[0] ?? {};
const recentNetCall = parseFloat(tideNow.net_call_premium ?? 0) - parseFloat(tide30Ago.net_call_premium ?? 0);
const recentNetPut  = parseFloat(tideNow.net_put_premium  ?? 0) - parseFloat(tide30Ago.net_put_premium  ?? 0);
const callAbs = Math.abs(recentNetCall), putAbs = Math.abs(recentNetPut);
const larger  = Math.max(callAbs, putAbs);
let sessionFlowBias = validTideBars.length === 0 ? 'no data' : 'neutral';
// Sign-aware: positive delta = net buying (bullish for calls, bearish for puts).
// Compare signed values so call-selling reads bearish, not bullish.
if (validTideBars.length > 0 && larger > 0 && Math.abs(callAbs - putAbs) / larger > 0.10) {
  sessionFlowBias = recentNetCall > recentNetPut ? 'bullish' : 'bearish';
}
const fmt = v => `$${(Math.abs(v) / 1e6).toFixed(2)}M${v < 0 ? ' (net sell)' : ''}`;
console.log(`Session flow (last 30 min): ${sessionFlowBias.toUpperCase()}`);
console.log(`Net call premium: ${fmt(recentNetCall)}  |  Net put premium: ${fmt(recentNetPut)}\n`);

// ── Raw API preview (first 3 items each) ───────────────────────────────────
console.log('─── Raw API Responses (first 3 items each) ───────────────────\n');

const dpPrints    = darkPoolData?.data  ?? darkPoolData  ?? [];
const flowItems   = flowData?.data      ?? flowData      ?? [];

// Derived here so the for loop and structure break check both have access.
const currentPrint = dpPrints[0];
const currentPrice = currentPrint ? parseFloat(currentPrint.price ?? currentPrint.executed_price ?? 0) : null;

console.log('Dark Pool (darkpool/{ticker}):');
console.log(JSON.stringify(dpPrints.slice(0, 3), null, 2));

console.log('\nOptions Flow (option-trades/flow-alerts):');
console.log(JSON.stringify(flowItems.slice(0, 3), null, 2));

console.log('\nOptions Volume (options-volume) — full response:');
console.log(JSON.stringify(optionsVolume, null, 2));

// ── Confidence tier modifier — ETF tide as confirmation/contradiction signal ─
// Confirming ETF upgrades one step; opposing ETF downgrades one step.
// 'none' tiers are unaffected (no classification to confirm or contradict).
function applyEtfTierModifier(baseTier, classification, etfBias) {
  if (baseTier === 'none') return 'none';
  // 'none' as floor: a 'low' tier opposed by ETF becomes 'none' (classification dismissed).
  const full = ['none', 'low', 'medium', 'high'];
  const idx  = full.indexOf(baseTier);
  if (idx === -1) return baseTier;

  let delta = 0;
  if (classification === 'buy_support') {
    if (etfBias === 'bullish') delta = +1;
    else if (etfBias === 'bearish') delta = -1;
  } else if (classification === 'sell_resistance') {
    if (etfBias === 'bearish') delta = +1;
    else if (etfBias === 'bullish') delta = -1;
  }

  return full[Math.max(0, Math.min(full.length - 1, idx + delta))];
}

// ── Score and classify each level ──────────────────────────────────────────
console.log('\n─── Level Scores ──────────────────────────────────────────────\n');

const results = levels.map(level => {
  const scored     = scoreLevel(level, { darkPoolData, flowData, optionsVolume });
  const classified = classifyLevel(scored);
  const gex        = gexContext(level, gexData);
  const baseTier   = getConfidenceTier(classified);
  const tier       = applyEtfTierModifier(baseTier, classified.classification, sessionFlowBias);
  return { ...classified, gex, baseTier, tier, prior_attempt_high: level.prior_attempt_high ?? null };
});

for (const r of results) {
  const gexStr      = `net_gex=${r.gex.net_gex.toLocaleString()}  gex_bias=${r.gex.gex_bias}`;
  const zeroedNote  = r.raw.flow_zeroed
    ? `\n       ↳ flow_bias zeroed — only ${r.raw.flow_match_count} match${r.raw.flow_match_count === 1 ? '' : 'es'} (minimum 4 required)`
    : '';
  let tierNote = '';
  if (r.baseTier !== 'none') {
    tierNote = r.baseTier !== r.tier
      ? `  [${r.baseTier}→${r.tier} | ETF ${sessionFlowBias}]`
      : `  [${r.tier} | ETF confirmed]`;
  }
  console.log(
    `${r.level_id} ($${r.price})  flow_matches=${r.raw.flow_match_count}  flow_bias=${r.raw.flow_bias}  ` +
    `buy=${r.scores.buy_support_score}  sell=${r.scores.sell_resistance_score}  ` +
    `cont=${r.scores.continuation_score}  ${gexStr}  → ${r.classification}` +
    `${r.structural_conflict ? '  ⚠ conflict' : ''}${tierNote}` +
    zeroedNote
  );
  const etfConfirms = (r.classification === 'buy_support'    && sessionFlowBias === 'bullish') ||
                      (r.classification === 'sell_resistance' && sessionFlowBias === 'bearish');
  if (r.structural_conflict && r.tier === 'high' && etfConfirms) {
    console.log('       ★ FULL STACK — resistance magnet + High confidence + ETF confirmed');
  }
  const isBoundary = (r.classification === 'buy_support'    && r.scores.buy_support_score    === 65) ||
                     (r.classification === 'sell_resistance' && r.scores.sell_resistance_score === 65);
  if (isBoundary) {
    console.log('       ⚡ boundary — score at minimum threshold (65)');
    console.log('          verify: dark pool ≥ +0.700 and flow matches ≥ 4');
    console.log('          if either condition fails → treat as no_edge in trading decisions');
  }
  // Lower high detection — fires when a prior attempt is recorded AND current
  // price is below it AND the prior attempt itself fell short of the level.
  // If prior_attempt_high ≥ level.price the level was reached — no flag.
  const pah = r.prior_attempt_high;
  if (pah != null && pah > 0 && pah < r.price && currentPrice !== null && currentPrice < pah) {
    console.log(`       ⚡ LOWER HIGH — second attempt below prior touch`);
    console.log(`          Prior touch: $${pah.toFixed(2)}`);
    console.log(`          Level price: $${r.price.toFixed(2)}`);
    console.log(`          Warning: momentum weakening — buyers failing to reach level`);
    console.log(`          Action: tighten stop, reduce size on next attempt`);
    console.log(`                  third attempt likely to fail or barely reach level`);
  }
}

// ── Cascade Risk Check ─────────────────────────────────────────────────────
// Post-scoring check only — does not affect any score calculations.
// Fires when all three conditions are met simultaneously.
//   Cond 1: MID dark_pool ≤ -0.700
//   Cond 2: S1 dark_pool = 0 (no prints) OR -1 (price-location artifact, zero support prints)
//   Cond 3: S2 structural void — flow_zeroed AND dark_pool = 0
const midResult = results.find(r => r.level_id === 'MID');
const s1Result  = results.find(r => r.level_id === 'S1');
const s2Result  = results.find(r => r.level_id === 'S2');

if (midResult && s1Result && s2Result) {
  const midDp = midResult.raw.dark_pool;
  const s1Dp  = s1Result.raw.dark_pool;
  const s2Dp  = s2Result.raw.dark_pool;

  const cond1 = midDp <= -0.700;
  const cond2 = s1Dp === 0 || s1Dp === -1;
  const cond3 = s2Result.raw.flow_zeroed === true && s2Dp === 0;

  console.log('\n─── Cascade Risk Check ────────────────────────────────────────\n');

  if (cond1 && cond2 && cond3) {
    const c2Desc = s1Dp === 0 ? 'zero — no prints in either window'
                              : 'artifact (-1.000) — price-location, zero support prints';
    console.log('⚠ CASCADE RISK');
    console.log(`  Condition 1: MID dark pool ${midDp.toFixed(4)} ≤ -0.700 ✓`);
    console.log(`  Condition 2: S1 dark pool = ${c2Desc} ✓`);
    console.log(`  Condition 3: S2 = structural void ✓`);
    console.log(`  Warning: if MID breaks, no institutional floor exists at S1 or S2`);
    console.log(`  GEX provides mechanical friction only`);
    console.log(`  Do not hold longs through MID break in this configuration`);
    console.log(`  Next floor: S2 GEX ${s2Result.gex.net_gex.toLocaleString()} — mechanical only`);
  } else {
    const c2Desc = s1Dp === 0  ? 'zero — no prints in either window'
                : s1Dp === -1  ? 'artifact (-1.000) — price-location, zero support prints'
                               : `populated (${s1Dp.toFixed(4)})`;
    console.log('CASCADE RISK: inactive');
    console.log(`  Condition 1: MID dark pool ${midDp.toFixed(4)} ≤ -0.700 — ${cond1 ? '✓ met' : '✗ not met'}`);
    console.log(`  Condition 2: S1 dark pool ${c2Desc} — ${cond2 ? '✓ met' : '✗ not met'}`);
    console.log(`  Condition 3: S2 structural void (flow_zeroed=${s2Result.raw.flow_zeroed}, dark_pool=${s2Dp}) — ${cond3 ? '✓ met' : '✗ not met'}`);
  }
}

// ── Structure Break Check + GEX Extension ─────────────────────────────────
// Post-scoring check only — does not affect any score calculations.
// Current price is derived from the most recent dark pool print (dpPrints[0]).
// Fires when price is outside the defined level structure (below S2 or above R2).
// On break: scans existing gexData for the highest-abs-GEX strike in the
// extension window (R2→R2*1.02 for upside, S2*0.98→S2 for downside) — no
// extra API call required, gexData is already in scope from the main fetch.

function findExtensionLevel(gexData, lo, hi) {
  const rows = gexData?.data ?? gexData ?? [];
  let best = null;
  let bestAbs = 0;
  for (const row of rows) {
    const strike = parseFloat(row.strike ?? 0);
    if (strike < lo || strike > hi) continue;
    const netGex = parseFloat(row.call_gex ?? 0) + parseFloat(row.put_gex ?? 0);
    const absGex = Math.abs(netGex);
    if (absGex > bestAbs) {
      bestAbs = absGex;
      best = { strike, netGex: Math.round(netGex) };
    }
  }
  return best;
}

const r2Result = results.find(r => r.level_id === 'R2'); // currentPrice already hoisted above for loop

if (r2Result && s2Result && currentPrice !== null && currentPrice > 0) {
  const r2Price = r2Result.price;
  const s2Price = s2Result.price;

  console.log('\n─── Structure Break Check ─────────────────────────────────────\n');

  if (currentPrice > r2Price) {
    console.log('⚠ STRUCTURE BREAK — UPSIDE');
    console.log(`  Price ${currentPrice.toFixed(2)} is above R2 ${r2Price.toFixed(2)} — outside defined structure`);
    console.log(`  No resistance levels defined above R2`);
    console.log(`  Action: trail stop from R2 ${r2Price.toFixed(2)} — do not set fixed target`);
    const r3 = findExtensionLevel(gexData, r2Price, r2Price * 1.02);
    if (r3) {
      const bias    = r3.netGex > 0 ? 'pinning' : 'expansion';
      const rawDist = r3.strike - currentPrice;
      const distStr = rawDist >= 0
        ? `$${rawDist.toFixed(2)} above current price`
        : `$${Math.abs(rawDist).toFixed(2)} below current price (already passed)`;
      console.log(`  R3 IDENTIFIED — $${r3.strike.toFixed(2)}`);
      console.log(`    Net GEX: ${r3.netGex.toLocaleString()}`);
      console.log(`    GEX bias: ${bias}`);
      console.log(`    Distance from current price: ${distStr}`);
      console.log(bias === 'pinning'
        ? `    R3 is a ceiling — price likely stalls here`
        : `    R3 is a breakout accelerator — price moves through quickly`);
    } else {
      console.log(`  R3: no significant GEX in range $${r2Price.toFixed(2)}–$${(r2Price * 1.02).toFixed(2)}`);
      console.log(`    Price is in low-GEX territory — moves may accelerate`);
      console.log(`    No mechanical level identified until next ±2% scan`);
    }
  } else if (currentPrice < s2Price) {
    console.log('⚠ STRUCTURE BREAK — DOWNSIDE');
    console.log(`  Price ${currentPrice.toFixed(2)} is below S2 ${s2Price.toFixed(2)} — outside defined structure`);
    console.log(`  No support levels defined below S2`);
    console.log(`  Action: trail stop from S2 ${s2Price.toFixed(2)} — do not hold shorts to undefined target`);
    const s3 = findExtensionLevel(gexData, s2Price * 0.98, s2Price);
    if (s3) {
      const bias    = s3.netGex > 0 ? 'pinning' : 'expansion';
      const rawDist = currentPrice - s3.strike;
      const distStr = rawDist >= 0
        ? `$${rawDist.toFixed(2)} above S3 (has not been reached)`
        : `$${Math.abs(rawDist).toFixed(2)} below S3 (already passed)`;
      console.log(`  S3 IDENTIFIED — $${s3.strike.toFixed(2)}`);
      console.log(`    Net GEX: ${s3.netGex.toLocaleString()}`);
      console.log(`    GEX bias: ${bias}`);
      console.log(`    Distance from current price: ${distStr}`);
      console.log(bias === 'pinning'
        ? `    S3 is a floor — price likely stalls here`
        : `    S3 is a breakdown accelerator — price moves through quickly`);
    } else {
      console.log(`  S3: no significant GEX in range $${(s2Price * 0.98).toFixed(2)}–$${s2Price.toFixed(2)}`);
      console.log(`    Price is in low-GEX territory — moves may accelerate`);
      console.log(`    No mechanical level identified until next ±2% scan`);
    }
  } else {
    console.log('STRUCTURE BREAK: none — price within defined range');
    console.log(`  Range: S2 ${s2Price.toFixed(2)} — R2 ${r2Price.toFixed(2)}`);
    console.log(`  Current price ${currentPrice.toFixed(2)} is within structure`);
  }
}

// ── Final classified JSON ───────────────────────────────────────────────────
console.log('\n─── Classified JSON Output ────────────────────────────────────\n');
console.log(JSON.stringify(results, null, 2));

// ── Plain-English summary ───────────────────────────────────────────────────
console.log('\n─── Plain-English Summary ─────────────────────────────────────\n');
for (const r of results) {
  console.log(toPlainEnglish(r));
}
console.log('');

// ── TradingView chart update ────────────────────────────────────────────────
// Assembles scoring results and draws them on the live TradingView chart.
// Fails silently if TradingView is not open — scoring engine is unaffected.
{
  // Re-derive cascade state from module-scope result refs.
  const _midDp = midResult?.raw.dark_pool ?? null;
  const _s1Dp  = s1Result?.raw.dark_pool  ?? null;
  const _s2Dp  = s2Result?.raw.dark_pool  ?? null;
  const _cond1 = _midDp !== null && _midDp <= -0.700;
  const _cond2 = _s1Dp === 0 || _s1Dp === -1;
  const _cond3 = !!(s2Result?.raw.flow_zeroed && _s2Dp === 0);

  // Structure break and extension level.
  const _r2Price   = r2Result?.price ?? null;
  const _s2Price   = s2Result?.price ?? null;
  const _breakUp   = currentPrice !== null && _r2Price !== null && currentPrice > _r2Price;
  const _breakDown = currentPrice !== null && _s2Price !== null && currentPrice < _s2Price;
  let _extPrice = null;
  if (_breakUp && _r2Price !== null) {
    const _ext = findExtensionLevel(gexData, _r2Price, _r2Price * 1.02);
    if (_ext) _extPrice = _ext.strike;
  } else if (_breakDown && _s2Price !== null) {
    const _ext = findExtensionLevel(gexData, _s2Price * 0.98, _s2Price);
    if (_ext) _extPrice = _ext.strike;
  }

  // Build level payloads.
  const _sorted = [...results].sort((a, b) => a.price - b.price);
  const _levelPayloads = results.map(r => {
    const primaryScore =
      r.classification === 'buy_support'    ? r.scores.buy_support_score
    : r.classification === 'sell_resistance' ? r.scores.sell_resistance_score
    :                                          r.scores.continuation_score;
    const passiveUp   = r.classification === 'buy_support'    && r.scores.buy_support_score    >= 65 && r.scores.continuation_score >= 40;
    const passiveDown = r.classification === 'sell_resistance' && r.scores.sell_resistance_score >= 65 && r.scores.continuation_score >= 40;
    let passiveTargetFrom = null;
    if (passiveUp) {
      const above = _sorted.filter(l => l.price > r.price);
      passiveTargetFrom = above.length > 0 ? above[0].level_id : null;
    } else if (passiveDown) {
      const below = _sorted.filter(l => l.price < r.price);
      passiveTargetFrom = below.length > 0 ? below[below.length - 1].level_id : null;
    }
    const etfConfirms = (r.classification === 'buy_support'    && sessionFlowBias === 'bullish') ||
                        (r.classification === 'sell_resistance' && sessionFlowBias === 'bearish');
    const lowerHigh = r.prior_attempt_high != null && r.prior_attempt_high > 0
      && r.prior_attempt_high < r.price && currentPrice !== null && currentPrice < r.prior_attempt_high;
    return {
      id:                  r.level_id,
      price:               r.price,
      type:                r.type,
      classification:      r.classification,
      score:               primaryScore,
      confidence:          r.tier,
      dark_pool:           r.raw.dark_pool,
      etf_direction:       sessionFlowBias,
      full_stack:          r.structural_conflict && r.tier === 'high' && etfConfirms,
      conflict:            r.structural_conflict,
      boundary:            (r.classification === 'buy_support'    && r.scores.buy_support_score    === 65) ||
                           (r.classification === 'sell_resistance' && r.scores.sell_resistance_score === 65),
      lower_high:          lowerHigh,
      passive_target:      passiveUp || passiveDown,
      passive_target_from: passiveTargetFrom,
    };
  });

  const tvResult = {
    session:      String(session),
    run_type:     input.run_type ?? 'unknown',
    fetched_at:   etNow(),
    current_price: currentPrice,
    cascade: {
      active: _cond1 && _cond2 && _cond3,
      mid_dp: _midDp,
    },
    structure_break: {
      active:         _breakUp || _breakDown,
      direction:      _breakUp ? 'upside' : _breakDown ? 'downside' : null,
      distance_to_r2: (_r2Price !== null && currentPrice !== null) ? +(_r2Price - currentPrice).toFixed(2) : null,
      distance_to_s2: (_s2Price !== null && currentPrice !== null) ? +(currentPrice - _s2Price).toFixed(2) : null,
      r3:             _extPrice,
    },
    levels: _levelPayloads,
  };

  // Preserve nq_ratio from previous run — saveNqRatio() writes it after drawing
  // but each scoring run overwrites the file. Read it before overwriting.
  try {
    const tvPath = new URL('../cache/tv-latest.json', import.meta.url);
    const prev = JSON.parse(readFileSync(tvPath, 'utf8'));
    if (prev?.nq_ratio != null) tvResult.nq_ratio = prev.nq_ratio;
  } catch { /* no prior file — skip */ }

  // Write scoring result for TradingView drawing.
  // Claude reads cache/tv-latest.json and calls MCP draw tools using its
  // persistent CDP session — shapes created that way survive process exit.
  try {
    const tvPath = new URL('../cache/tv-latest.json', import.meta.url);
    writeFileSync(tvPath, JSON.stringify(tvResult, null, 2));
    console.log(`\n[TV] Scoring result saved → cache/tv-latest.json`);
  } catch (err) {
    console.warn(`\n[TV] Could not write tv-latest.json: ${err.message}`);
  }

  // Post result to dashboard API (fails silently if server not running).
  const DASHBOARD_API = process.env.DASHBOARD_API_URL || 'http://localhost:3001';
  try {
    const res = await fetch(`${DASHBOARD_API}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tvResult)
    });
    if (res.ok) console.log('[dashboard] Result posted');
    else console.warn(`[dashboard] POST returned ${res.status}`);
  } catch (err) {
    console.warn('[dashboard] API unavailable:', err.message);
  }
}

