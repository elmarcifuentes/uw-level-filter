# UW Level Scoring Tool

Scores QQQ price levels against Unusual Whales dark pool, options flow, and GEX data. Outputs structured classifications (buy_support / sell_resistance / no_edge) with confidence tiers, cascade warning, structure break detection, and GEX extension identification.

## Quick start

```bash
npm install
cp .env.example .env   # add your UW_API_KEY
npm start
```

---

## Weights

| Signal | Weight |
|--------|--------|
| Options bias (W1) | 0.35 |
| Dark pool strength (W2) | 0.35 |
| Flow bias (W3) | 0.20 |
| Distance (W4) | 0.10 |

## Protective features

| Feature | Trigger |
|---------|---------|
| Cascade warning | MID dp ≤ −0.700 AND S1 artifact/zero AND S2 structural void |
| Structure break upside | Current price > R2 |
| Structure break downside | Current price < S2 |
| GEX extension (R3/S3) | Auto-runs on structure break |
| Lower high flag | prior_attempt_high set in sample-levels.json |
| Boundary flag | Primary score exactly 65 |
