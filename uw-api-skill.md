# Unusual Whales API Skill - Complete Reference

## Core Information

**Base URL:** `https://api.unusualwhales.com`

**Required Headers (All Requests):**
- `Authorization: Bearer <API_TOKEN>`
- `UW-CLIENT-API-ID: 100001`

**Method:** All endpoints use GET requests only.

## Valid Endpoints

### Flow & Market Data
- `/api/option-trades/flow-alerts` - Unusual options activity
- `/api/screener/option-contracts` - Options screening/hottest chains
- `/api/stock/{ticker}/flow-recent` - Recent ticker-specific flow
- `/api/darkpool/{ticker}` - Dark pool trades by ticker
- `/api/darkpool/recent` - Market-wide dark pool activity
- `/api/market/market-tide` - Market sentiment data
- `/api/stock/{ticker}/net-prem-ticks` - Net premium ticks

### Options & Greeks
- `/api/stock/{ticker}/option-contracts` - Options list and details
- `/api/stock/{ticker}/greeks` - Greeks by strike and expiry
- `/api/stock/{ticker}/greek-exposure/strike` - Static gamma exposure
- `/api/stock/{ticker}/spot-exposures/strike` - Spot gamma exposure
- `/api/stock/{ticker}/interpolated-iv` - IV and percentiles
- `/api/stock/{ticker}/options-volume` - Volume and put/call ratios

### Trading & News
- `/api/insider/transactions` - Insider trading activity
- `/api/congress/recent-trades` - Politician trades
- `/api/news/headlines` - Market news

### Financials & Technicals
- `/api/stock/{ticker}/financials` - Full financial data
- `/api/stock/{ticker}/income-statements` - Income statement details
- `/api/stock/{ticker}/balance-sheets` - Balance sheet information
- `/api/stock/{ticker}/cash-flows` - Cash flow statements
- `/api/stock/{ticker}/earnings` - Earnings history
- `/api/stock/{ticker}/technical-indicator/{function}` - Technical indicators (RSI, MACD, BBANDS, etc.)

## Critical Prohibitions

Never use: POST/PUT/DELETE methods, `/api/v1/` or `/api/v2/` paths, `apiKey` query parameters, or hallucinated endpoints like `/api/options/flow` or `/api/unusual-activity`.
