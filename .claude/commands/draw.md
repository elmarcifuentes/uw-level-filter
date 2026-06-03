Draw the latest UW Level Scoring results on both TradingView charts (QQQ right + NQ left).
Use outside the 9:30–9:35 critical window. For maximum speed during that window, use /draw-qqq instead.

## How it works
- Each chart is cleared then redrawn — old levels are automatically deleted every time
- Text is embedded in the horizontal line itself (not a separate text box)
- ⚡ ALL draw_shape calls fire in ONE parallel batch per chart (not sequentially)
- NQ ratio is read from cache/tv-latest.json (nq_ratio field) if available, otherwise computed live
- Ratio is saved back to cache after each run so /draw-qqq can reuse it

---

## Steps

**0. Connect + read data**
tv_health_check — reconnects to active tab.

Read scoring data and cached ratio:
```
node -e "import { readLatestResult } from './src/tvDraw.js'; const r = readLatestResult(); console.log(r ? JSON.stringify({ session: r.session, run_type: r.run_type, current_price: r.current_price, nq_ratio: r.nq_ratio }) : 'null');" --input-type=module
```
If null → "Run `npm start` first." and stop.

**1. Get QQQ visible range (fresh, right before drawing)**
⚠ Always get range immediately before drawing. Use `right = to - 300`, `left = from`.
Click right chart: ui_mouse_click x=3840, y=700
```js
(function(){ var api=window.TradingViewApi._activeChartWidgetWV.value(); api.removeAllShapes(); var r=api.getVisibleRange(); return {right:r.to-300, left:r.from, sym:api.symbol()}; })()
```
Confirm symbol contains QQQ.

**2. Get NQ levels and visible range**
Click left (NQ) chart: ui_mouse_click x=1000, y=700
Run GET_NQ_LEVELS_SCRIPT via ui_evaluate:
```
node -e "import { GET_NQ_LEVELS_SCRIPT } from './src/tvDraw.js'; console.log(GET_NQ_LEVELS_SCRIPT);" --input-type=module
```
Pass that expression to ui_evaluate → returns `{ r2, r1, mid, s1, s2, ratio }`.
If null, fall back to cached `nq_ratio` from step 0, then to data_get_ohlcv ÷ current_price.
Also get NQ visible range in the same ui_evaluate call.
Clear NQ shapes: `window.TradingViewApi._activeChartWidgetWV.value().removeAllShapes()`

**3. Build both op lists**
```
node -e "
  import { readLatestResult, buildDrawOps } from './src/tvDraw.js';
  const r = readLatestResult();
  const ratio = NQ_RATIO;
  const nqMap = { R2:NQ_R2, R1:NQ_R1, MID:NQ_MID, S1:NQ_S1, S2:NQ_S2 };
  const qOps = buildDrawOps(r, { from: QQQ_LEFT, to: QQQ_RIGHT+300 }, ratio, 'qqq');
  const nOps = buildDrawOps(r, { from: NQ_LEFT, to: NQ_RIGHT+300 }, ratio, 'nq');
  const qqqMap = { 'R2_PRICE':'R2', 'R1_PRICE':'R1', 'MID_PRICE':'MID', 'S1_PRICE':'S1', 'S2_PRICE':'S2' };
  const qqqPriceMap = {};
  r.levels.forEach(l => qqqPriceMap[l.price] = l.level_id);
  nOps.filter(o=>o.shape==='horizontal_line').forEach(o=>{
    const id = Object.keys(nqMap).find(k=>o.text.startsWith('['+k+']'));
    if (id) o.point.price = nqMap[id];
  });
  nOps.filter(o=>o.shape==='trend_line').forEach(o=>{
    const id1 = qqqPriceMap[o.point.price]; const id2 = qqqPriceMap[o.point2?.price];
    if (id1 && nqMap[id1]) o.point.price = nqMap[id1];
    if (id2 && nqMap[id2]) o.point2.price = nqMap[id2];
  });
  nOps.filter(o=>o.shape==='text' && o.text==='TARGET +$1.70').forEach(o=>{
    const qp = o.point.price;
    const r1p = r.levels.find(l=>l.level_id==='R1')?.price;
    const r2p = r.levels.find(l=>l.level_id==='R2')?.price;
    const s1p = r.levels.find(l=>l.level_id==='S1')?.price;
    const s2p = r.levels.find(l=>l.level_id==='S2')?.price;
    if (r1p && r2p && Math.abs(qp-(r1p+r2p)/2)<2) o.point.price = Math.round((nqMap.R1+nqMap.R2)/2);
    else if (s1p && s2p && Math.abs(qp-(s1p+s2p)/2)<2) o.point.price = Math.round((nqMap.S1+nqMap.S2)/2);
  });
  const nqCasc = nOps.find(o=>o.shape==='rectangle');
  if (nqCasc) { nqCasc.point.price=nqMap.MID; nqCasc.point2.price=nqMap.S1; }
  process.stdout.write(JSON.stringify({ qqq: qOps, nq: nOps }));
" --input-type=module
```

**4. Draw QQQ — single parallel batch**
Click right chart: ui_mouse_click x=3840, y=700
⚡ Call ALL draw_shape ops simultaneously — send every QQQ op as parallel tool calls in ONE message.

**5. Draw NQ — single parallel batch**
Click left chart: ui_mouse_click x=1000, y=700
⚡ Call ALL draw_shape ops simultaneously — send every NQ op as parallel tool calls in ONE message.

**6. Update QQQ Levels to NQ indicator + save ratio**
Get indicator id:
```js
(function(){ var api=window.TradingViewApi._activeChartWidgetWV.value(); var studies=api.getAllStudies(); var id=null; studies.forEach(function(s){ if(s.name.indexOf('QQQ Levels to NQ')>=0) id=s.id; }); return id; })()
```
Call indicator_set_inputs:
```json
{"in_2": NQ_RATIO, "in_5": R2_PRICE, "in_6": R1_PRICE, "in_7": MID_PRICE, "in_8": S1_PRICE, "in_9": S2_PRICE}
```
Save ratio to cache so /draw-qqq can reuse it:
```
node -e "import { saveNqRatio } from './src/tvDraw.js'; saveNqRatio(NQ_RATIO);" --input-type=module
```

**7. Confirm**
```js
window.TradingViewApi._activeChartWidgetWV.value().getAllShapes().length
```
Report: "Drew N on QQQ + N on NQ | Session: DATE | NQ ratio: X.XXXX saved to cache"

## Auto-delete
`removeAllShapes()` runs before every draw. Manual drawings will be removed. Tell Claude to preserve them if needed.
