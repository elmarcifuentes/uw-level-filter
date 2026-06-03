/**
 * TradingView draw-operations builder for UW Level Scoring Tool.
 *
 * Architecture note:
 *   Shapes created via a short-lived CDP session (separate Node.js process)
 *   are disposed when that process exits. The ONLY way shapes persist on the
 *   TradingView chart is to create them through the MCP server's CDP session,
 *   which Claude owns and keeps alive.
 *
 *   Workflow:
 *     1. npm start  → scores levels, writes cache/tv-latest.json
 *     2. Claude reads cache/tv-latest.json via buildDrawOps()
 *     3. Claude calls draw_shape MCP tool for each op → shapes persist
 *
 * buildDrawOps(result, visibleRange) returns the full list of draw_shape
 * arguments so the caller (Claude) can execute them via MCP tools.
 */

import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dir = dirname(fileURLToPath(import.meta.url));

// ── Helpers ───────────────────────────────────────────────────────────────

function colorFor(classification, levelType) {
  if (classification === 'buy_support')     return '#1A7A4A';
  if (classification === 'sell_resistance') return '#C0392B';
  if (levelType === 'mid')                  return '#1B8CA6';
  return '#6B7280';
}

function lineWidth(confidence) {
  if (confidence === 'high')   return 3;
  if (confidence === 'medium') return 2;
  return 1;
}

function lineStyle(confidence) {
  return confidence === 'none' ? 2 : 0; // 2=dashed, 0=solid
}

function dpArrow(dp) {
  if (dp == null || isNaN(dp)) return '—';
  if (dp >= 0.300)  return '↑';
  if (dp <= -0.300) return '↓';
  return '—';
}

function etfArrow(etf) {
  if (etf === 'bullish') return '↑';
  if (etf === 'bearish') return '↓';
  return '—';
}

function clsAbbrev(cls) {
  if (cls === 'buy_support')     return 'BUY SUP';
  if (cls === 'sell_resistance') return 'SELL RES';
  return 'NO EDGE';
}

// chartType='qqq': "$742.64 / NQ 30,571"   chartType='nq': "NQ 30,571 / $742.64"
function levelLabel(lv, nqRatio, chartType) {
  let flags = '';
  if (lv.full_stack)  flags += '★';
  if (lv.conflict)    flags += '⚠';
  if (lv.boundary)    flags += '⚡';
  if (lv.lower_high)  flags += '↙';
  const flagStr = flags ? ' ' + flags : '';
  const qqq     = typeof lv.price === 'number' ? lv.price.toFixed(2) : '?';
  const nqVal   = nqRatio != null ? Math.round(lv.price * nqRatio).toLocaleString() : null;
  const priceStr = chartType === 'nq' && nqVal != null
    ? `NQ ${nqVal} / $${qqq}`
    : (nqVal != null ? `$${qqq} / NQ ${nqVal}` : `$${qqq}`);
  return (
    `[${lv.id}]  ${priceStr}` +
    ` | ${clsAbbrev(lv.classification)} ${lv.score}${flagStr}` +
    ` | DP${dpArrow(lv.dark_pool)} ETF${etfArrow(lv.etf_direction)}`
  );
}

// ── Core builder ──────────────────────────────────────────────────────────

/**
 * Build the full list of draw_shape call arguments from a scoring result.
 * Each element is a draw_shape parameter object ready to pass to the MCP tool.
 *
 * @param {object} result       - scoring result from cache/tv-latest.json
 * @param {object} visibleRange - { from, to } unix timestamps from chart_get_visible_range
 * @param {number|null} nqRatio  - NQ price / QQQ price, or null to omit NQ equivalent
 * @param {'qqq'|'nq'}  chartType - 'qqq' draws lines at QQQ prices; 'nq' draws at NQ prices
 * @returns {Array} list of draw_shape argument objects
 */
export function buildDrawOps(result, visibleRange, nqRatio = null, chartType = 'qqq') {
  const { levels = [], cascade = {}, structure_break = {}, session, run_type, fetched_at, current_price } = result;

  const now      = Math.floor(Date.now() / 1000);
  const leftTime  = visibleRange?.from ?? now - 86400;
  const rightTime = visibleRange?.to   ?? now;
  const midTime   = Math.floor((leftTime + rightTime) / 2);

  const ops = [];

  // ── 1. Level lines with text embedded inline ──────────────────────────
  // One horizontal_line per level — text appears ON the line, no separate shape.
  // For NQ chart, lines are drawn at NQ prices (QQQ × ratio).
  for (const lv of levels) {
    if (!lv.price) continue;
    const color     = colorFor(lv.classification, lv.type);
    const linePrice = chartType === 'nq' && nqRatio != null
      ? Math.round(lv.price * nqRatio)
      : lv.price;

    ops.push({
      shape: 'horizontal_line',
      point: { time: rightTime, price: linePrice },
      text:  levelLabel(lv, nqRatio, chartType),
      overrides: JSON.stringify({ linecolor: color, linewidth: lineWidth(lv.confidence), linestyle: lineStyle(lv.confidence) }),
    });
  }

  // ── 2. Cascade band ────────────────────────────────────────────────────
  if (cascade.active) {
    const midLv = levels.find(l => l.id === 'MID');
    const s1Lv  = levels.find(l => l.id === 'S1');
    if (midLv?.price && s1Lv?.price) {
      const priceFor = p => (chartType === 'nq' && nqRatio != null) ? Math.round(p * nqRatio) : p;
      const top    = Math.max(priceFor(midLv.price), priceFor(s1Lv.price));
      const bottom = Math.min(priceFor(midLv.price), priceFor(s1Lv.price));
      ops.push({
        shape:  'rectangle',
        point:  { time: leftTime,  price: top },
        point2: { time: rightTime, price: bottom },
        overrides: JSON.stringify({ backgroundColor: '#C0392B', backgroundTransparency: 20, borderColor: '#C0392B', borderWidth: 1 }),
      });
      ops.push({
        shape: 'text',
        point: { time: midTime, price: (top + bottom) / 2 },
        text:  '⚠ CASCADE — no floor below MID',
        overrides: JSON.stringify({ color: '#C0392B', fontsize: 13, bold: true }),
      });
    }
  }

  // ── 3. Passive target arrows ───────────────────────────────────────────
  for (const lv of levels) {
    if (!lv.passive_target || !lv.passive_target_from) continue;
    const tgt = levels.find(l => l.id === lv.passive_target_from);
    if (!tgt?.price) continue;
    const lineColor = lv.classification === 'buy_support' ? '#1A7A4A' : '#C0392B';
    const dist      = tgt.price - lv.price;
    ops.push({
      shape:  'trend_line',
      point:  { time: leftTime,  price: lv.price },
      point2: { time: rightTime, price: tgt.price },
      overrides: JSON.stringify({ linecolor: lineColor, linewidth: 1, linestyle: 2 }),
    });
    ops.push({
      shape: 'text',
      point: { time: midTime, price: (lv.price + tgt.price) / 2 },
      text:  `TARGET ${dist >= 0 ? '+' : ''}$${Math.abs(dist).toFixed(2)}`,
      overrides: JSON.stringify({ color: lineColor, fontsize: 11 }),
    });
  }

  // ── 4. Structure break label ───────────────────────────────────────────
  const sb = structure_break;
  let sbText, sbColor;
  if (sb.active) {
    const ext = sb.r3 != null ? ` — R3: $${Number(sb.r3).toFixed(2)}` : '';
    sbText  = `⚠ STRUCTURE BREAK ${(sb.direction || '').toUpperCase()}${ext}`;
    sbColor = '#E67E22';
  } else {
    const r2s = sb.distance_to_r2 != null ? `R2 $${Number(sb.distance_to_r2).toFixed(2)} away` : 'R2 —';
    const s2s = sb.distance_to_s2 != null ? `S2 $${Number(sb.distance_to_s2).toFixed(2)} away` : 'S2 —';
    sbText  = `${r2s} | ${s2s}`;
    sbColor = '#6B7280';
  }
  const allPrices    = levels.map(l => l.price).filter(Boolean);
  const highestQqq   = allPrices.length ? Math.max(...allPrices) : (current_price || 0);
  const scalePrice   = p => (chartType === 'nq' && nqRatio != null) ? Math.round(p * nqRatio) : p;
  const highestPrice = scalePrice(highestQqq);

  ops.push({
    shape: 'text',
    point: { time: rightTime, price: highestPrice * 1.0008 },
    text:  sbText,
    overrides: JSON.stringify({ color: sbColor, fontsize: 12, bold: sb.active }),
  });

  // ── 5. Session info ────────────────────────────────────────────────────
  const priceStr  = current_price != null ? `$${Number(current_price).toFixed(2)}` : '—';
  const ratioStr  = nqRatio != null ? `  NQ ratio: ${nqRatio.toFixed(2)}` : '';
  ops.push({
    shape: 'text',
    point: { time: leftTime, price: highestPrice * 1.0015 },
    text:  `${session || ''}  ${run_type || ''}  |  Fetch: ${fetched_at || '—'}  |  Price: ${priceStr}${ratioStr}`,
    overrides: JSON.stringify({ color: '#9CA3AF', fontsize: 11 }),
  });

  return ops;
}

/**
 * JavaScript expression (for ui_evaluate) that reads the DYNAMICALLY LOCKED
 * NQ/QQQ ratio from the chart indicators.
 *
 * ⚠ Ratio source note:
 *   The "Predictive Ranges" indicator's in_17 (QQQ/NQ ≈ 0.0238 → ratio 42.02)
 *   has been observed to differ from the actual NQ/QQQ ratio locked by the
 *   "QQQ Levels to NQ" indicator (ratio ≈ 41.16). The Predictive Ranges indicator
 *   may update its ratio continuously (0930–2359 window) while the QQQ Levels to
 *   NQ indicator locks at 0930–0935 only. Use the value from "QQQ Levels to NQ"
 *   pine labels/lines as the authoritative source when possible.
 *
 * Fallback chain:
 *   1. QQQ Levels to NQ indicator (in_2, Manual Ratio) — user-maintained per session
 *   2. Predictive Ranges indicator (in_17, inverted) — approximate, may differ by ~1%
 *   3. null — NQ column omitted from labels
 *
 * Returns a number (the NQ multiplier) or null.
 */
export const GET_NQ_RATIO_SCRIPT = `(function() {
  try {
    var api = window.TradingViewApi._activeChartWidgetWV.value();
    var studies = api.getAllStudies();
    // Priority 1: QQQ Levels to NQ indicator — Manual Ratio (in_2).
    // User sets/verifies this each session from the actual 9:30-9:35 lock.
    // in_17 from Predictive Ranges can differ by ~1% so is demoted to fallback.
    var nqId = null;
    studies.forEach(function(s) {
      if (s.name.indexOf('QQQ Levels to NQ') >= 0) nqId = s.id;
    });
    if (nqId) {
      var nqStudy = api.getStudyById(nqId);
      var nqVals = nqStudy.getInputValues();
      for (var j = 0; j < nqVals.length; j++) {
        if (nqVals[j].id === 'in_2' && nqVals[j].value > 0) return +nqVals[j].value;
      }
    }
    // Priority 2: Predictive Ranges indicator — in_17 inverted (approximate, may differ ~1%)
    var predId = null;
    studies.forEach(function(s) {
      if (s.name.indexOf('Predictive Ranges') >= 0 && s.name.indexOf('Reference Symbol') >= 0) predId = s.id;
    });
    if (predId) {
      var predStudy = api.getStudyById(predId);
      var predVals = predStudy.getInputValues();
      for (var i = 0; i < predVals.length; i++) {
        if (predVals[i].id === 'in_17' && predVals[i].value > 0 && predVals[i].value < 1) {
          return +(1 / predVals[i].value).toFixed(4);
        }
      }
    }
    return null;
  } catch(e) { return null; }
})()`;

/**
 * JavaScript expression (for ui_evaluate) that reads the ACTUAL LOCKED NQ price
 * values from the "QQQ Levels to NQ" indicator's series data.
 *
 * In "Custom Window Lock" mode the indicator computes NQ_price/QQQ_price at
 * 9:30–9:35 AM and uses that ratio to convert the 5 QQQ level inputs to NQ.
 * These exact NQ values live in the indicator's last bar data at indices 1–5
 * of the value array (index 0 = timestamp).
 *
 * Using series data is more accurate than computing ratio×price because it
 * reflects the exact ratio the indicator locked at the open — not current
 * market prices which may have drifted.
 *
 * Returns: { r2, r1, mid, s1, s2, ratio } with NQ prices rounded to integers,
 * or null if the indicator or data is unavailable.
 */
export const GET_NQ_LEVELS_SCRIPT = `(function() {
  try {
    var api = window.TradingViewApi._activeChartWidgetWV.value();
    var model = api._chartWidget.model().model();
    var sources = model.dataSources();
    var nqStudy = null;
    sources.forEach(function(s) {
      try { if (s.metaInfo().shortDescription.indexOf('QQQ Levels to NQ') >= 0) nqStudy = s; } catch(e) {}
    });
    if (!nqStudy) return null;
    var bars = nqStudy.data ? nqStudy.data() : null;
    var last = bars ? bars.last() : null;
    if (!last || !last.value || last.value.length < 6) return null;
    var v = last.value;
    // v[0]=timestamp, v[1..5]=NQ equivalents of QQQ Range Level 1..5 (R2,R1,MID,S1,S2)
    var r2 = Math.round(v[1]); var r1 = Math.round(v[2]);
    var mid = Math.round(v[3]); var s1 = Math.round(v[4]); var s2 = Math.round(v[5]);
    // Back-calculate ratio from study inputs for label display
    var studies = api.getAllStudies(); var nqId = null;
    studies.forEach(function(s){ if(s.name.indexOf('QQQ Levels to NQ')>=0) nqId=s.id; });
    var ratio = null;
    if (nqId) {
      var inp = api.getStudyById(nqId).getInputValues();
      var qqq5 = null;
      inp.forEach(function(i){ if(i.id==='in_5') qqq5=i.value; });
      if (qqq5 && qqq5 > 0) ratio = +(v[1] / qqq5).toFixed(4);
    }
    return { r2:r2, r1:r1, mid:mid, s1:s1, s2:s2, ratio:ratio };
  } catch(e) { return null; }
})()`;

/**
 * Read the latest scoring result from cache/tv-latest.json.
 * Returns null if the file doesn't exist yet.
 */
export function readLatestResult() {
  try {
    const p = join(__dir, '../cache/tv-latest.json');
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Save the computed NQ/QQQ ratio back into cache/tv-latest.json.
 * Called after a full /draw run so /draw-qqq can reuse it without
 * fetching a live NQ price.
 */
export function saveNqRatio(ratio) {
  try {
    if (ratio == null || isNaN(ratio)) return;
    const p = join(__dir, '../cache/tv-latest.json');
    const data = JSON.parse(readFileSync(p, 'utf8'));
    data.nq_ratio = +Number(ratio).toFixed(4);
    writeFileSync(p, JSON.stringify(data, null, 2));
  } catch { /* ignore — never crash draw flow */ }
}
