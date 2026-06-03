Draw QQQ chart only — fast path for the 9:30–9:35 critical window.
Does NOT touch the NQ chart. Uses cached NQ ratio to skip one MCP call.

## Steps

**0. Connect**
tv_health_check — reconnects to active tab.

**1. Read scoring data + cached ratio**
```
node -e "import { readLatestResult } from './src/tvDraw.js'; const r = readLatestResult(); console.log(JSON.stringify({ session: r?.session, run_type: r?.run_type, current_price: r?.current_price, nq_ratio: r?.nq_ratio }));" --input-type=module
```
If null → "Run `npm start` first." and stop.
Use `nq_ratio` from file if present. If missing or null, run GET_NQ_LEVELS_SCRIPT via ui_evaluate to get live ratio (fallback only).

**2. Get QQQ visible range (fresh, right before drawing)**
Click QQQ chart: ui_mouse_click x=3840, y=700
```js
(function(){ var api=window.TradingViewApi._activeChartWidgetWV.value(); api.removeAllShapes(); var r=api.getVisibleRange(); return {right:r.to-300, left:r.from, sym:api.symbol()}; })()
```
Confirm symbol contains QQQ.

**3. Build QQQ ops**
```
node -e "
  import { readLatestResult, buildDrawOps } from './src/tvDraw.js';
  const r = readLatestResult();
  const ops = buildDrawOps(r, { from: LEFT, to: RIGHT }, NQ_RATIO, 'qqq');
  console.log(JSON.stringify(ops));
" --input-type=module
```
Replace LEFT, RIGHT with timestamps from step 2 (use `right` value, set `to = right + 300`). Use `NQ_RATIO` from step 1.

**4. Draw ALL QQQ shapes in ONE parallel batch**
⚡ PARALLEL: call ALL draw_shape MCP tools simultaneously in a single message.
Do not call them one by one — send all ops as parallel tool calls in one response.

**5. Confirm**
```js
window.TradingViewApi._activeChartWidgetWV.value().getAllShapes().length
```

**Report:** "QQQ updated — N shapes | Session: DATE | NQ ratio: X.XX (cached)"

## Speed notes
- Cached ratio avoids one `ui_evaluate` round-trip
- Single parallel draw_shape batch replaces N sequential calls
- NQ chart is untouched — do NOT click x=1000
