# Daily money dashboard (Google Sheets)

Ad spend next to what really happened, one row per day (India time). Revenue comes from our own `payments`
table, not from Meta: the pixel and the Conversions API miss buyers who come back later by typing the URL.

- **You type** each day's ad spend (and, if you like, Meta's purchase count) in the Sheet's **Ad spend** tab.
- **Supabase** keeps that spend (`ad_spend`) and adds up each day from our own tables (`daily_report()`, migration 0010):
  visitors, visitors from ads, gift makers, gifts made, unlock-page views, pay taps, checkouts, sales, revenue,
  sales from a Meta ad click (fbclid / utm_source kept at checkout), creator-code sales, sales by gift type, free-code unlocks.
- **The Sheet** (`tools/google-sheets/kholona-dashboard.gs`) refreshes every hour and works out the rest.
- **Where buyers stop** (migration 0012, `GET /api/admin/checkout`): the payment step split by browser (Instagram /
  Facebook in-app vs Chrome / Safari) and phone, Razorpay's failure reasons, and the maker step by step. Shown in the
  **Checkout** and **Maker steps** tabs.

## Set up once (about 10 minutes)

1. **Supabase:** SQL Editor → New query → paste `supabase/migrations/0010_daily_report.sql` → Run. Then the same for
   `supabase/migrations/0012_checkout_report.sql` (the Checkout and Maker steps tabs) and
   `supabase/migrations/0014_product_report.sql` (sales per product, including products without ads).
2. **Vercel:** Settings → Environment Variables → add `REPORT_TOKEN` = 32 or more random letters and numbers
   (a password manager's generator is fine). Redeploy. This key can only read the daily numbers and save ad spend;
   `ADMIN_TOKEN` also works but is better kept out of a spreadsheet.
3. **Google Sheets:** create a new Sheet → Extensions → Apps Script → delete what is there → paste all of
   `tools/google-sheets/kholona-dashboard.gs` → Save. Go back to the Sheet and reload it.
4. A **Kholona** menu appears. Kholona → **Set up the dashboard**. Google asks for permission (it needs to edit this
   Sheet, reach kholona.in and refresh on a timer). Paste `REPORT_TOKEN` when asked.

It loads the last 120 days at once. Change the website, GST, Razorpay fee, the date the fee starts or days in the
**Settings** tab.

**Updating an existing Sheet** to a newer script: Extensions → Apps Script, select all, paste the new file, save, then
Kholona → **Set up the dashboard**. Typed ad spend and settings are kept.

## Fill ad spend automatically (recommended, 5 minutes once)

The Sheet can pull spend from Meta every hour, so you type nothing. It fills the last 14 days of **Ad spend**: the
total (B), Meta's purchase count (C) and each campaign (E–G). A campaign fills a column when its name contains one of
the words in **Settings rows 14–16** (defaults: sorry, apolog · birthday, bday, hbd, hpd, january · love, ily, valentine,
propose; any case, comma-separated, the top row wins). Anything else still counts in the total; the status line and the
Dashboard name it, so add a word from its name and refresh.

1. You need a Meta app in your business. If you have none: developers.facebook.com → My apps → Create app → Other →
   Business → connect it to your business portfolio.
2. business.facebook.com → Settings → Users → **System users** → Add → name it "Kholona sheet", role Employee.
3. On that system user: **Assign assets** → Ad accounts → your ad account → **View performance** → Save.
4. **Generate new token** → pick your app → expiry **Never** → tick **ads_read** → Generate. Copy the token.
5. In the Sheet: Kholona → **Connect Meta Ads…** → paste the ad account ID (the long number in Ads Manager), then the token.

The token is kept in the script's private settings, not in any cell. To stop, run Connect Meta Ads… again and leave
the token blank. Days come in the ad account's time zone (set it to Asia/Kolkata in Ads Manager settings so days line up).

If the status line says **Meta refused (200): API access blocked**, Meta has restricted the app behind the token (a
new token from the same app gets the same answer). developers.facebook.com → My apps → your app: clear the alert it
shows (verify the business or the app, or accept the terms it asks for). If it can't be cleared, create a new app
(step 1), add it to the system user (Assign assets → Apps), generate a token from the new app (step 4) and paste it
in (step 5). Until then, type yesterday's spend in E–G as below.

## Every morning without Meta connected (1 minute)

Ads Manager → yesterday → "Amount spent" for each campaign → type them in **Ad spend** next to yesterday's date, in the
**Sorry**, **Birthday** and **I love you** columns (E–G). The total works itself out; leave column B blank. (Older days
with a total typed in B still work, and a number in B wins over E–G.)
Optionally type the "Purchases" Ads Manager shows for that day in column C. Kholona → Refresh now, or wait for the hourly refresh.
A blank spend cell means "no spend entered" and is cleared in Supabase too: the Sheet is the source of truth.

## What you see

**Dashboard**, top to bottom:

- **Filters (row 3, stays put while you scroll):** 📅 Period (last 7 / 14 / 30 days, this month, last month, yesterday,
  today, or custom dates in E3–G3) and 🎯 Campaign (all ads or one). The tiles, the campaign table, the pink column of
  the table, the previous-period column and most insights follow them; the comparison is always the same number of days
  just before. The campaign filter changes ad spend, revenue, profit, ROAS, sales and cost per sale; site rows stay for
  everyone. Your choice is kept when the dashboard is rebuilt.
- **Insights** include: break-even pace (sales a day needed vs made), what moving the weakest campaign's budget to the
  best would have made, spend in no campaign, **marginal ROAS** (a least-squares line of daily revenue on daily spend over
  the last 30 days: what the next ₹100 returns, the correlation, and revenue a day without ads), whether yesterday was
  unusual (z-score against the 28 days before), the biggest funnel leak and what +10 points there is worth, Meta's count
  vs real sales, weekdays, gift mix and the best day. The numbers behind them are in the hidden Chart data tab (AJ–AK).

- **Tiles, for the period picked:** profit, real ROAS, sales a day, month-end profit forecast (this month so far plus the remaining
  days at the last 7 days' pace), cost per sale against the break-even cost per sale, visitor → sale. Each with the change
  against the 7 days before.
- **By campaign, for the period picked:** spend, sales, revenue, profit, real ROAS, cost per sale, a 14-day profit sparkline and
  **What to do**: 🟢 scale +20% (ROAS ≥ 1.5x), 🟡 hold and test creatives (1.0–1.5x), 🔴 cut or pause (below 1.0x, or 2×
  break-even spent with no sale), ⚪ too early (under 3 sales and under 3× break-even spent: ROAS on 1–2 sales is luck).
- **The period table:** Today so far · Yesterday · the period picked · the previous period · Change (green = better,
  red = worse; cost per sale going up is red) · Last 30 days · This month, for ad spend incl. GST, revenue after
fees, profit, real ROAS, sales, cost per sale, revenue per sale, sales from ad clicks, Meta's count and how much of the
real sales it saw, visitors, visitor → sale, gifts made, saw the price, tapped pay, free-code unlocks. Then, in plain words:

- whether the last 7 days made money, and what to do (raise budget, test new creatives, or pause the weakest ad);
- break-even: what one sale leaves after fees, and the highest cost per purchase Ads Manager can show before you lose money;
- how many real sales Meta counted;
- revenue this week vs last week; the best day of the month;
- the funnel for the week and its biggest leak (the step fewest people get through);
- the share of sales from ad clicks, and birthday vs sorry vs other.

Charts: ad spend vs revenue, real ROAS by day with the break-even line, sales from ad clicks vs everything else,
the funnel, sales by gift, profit by day.

- **By product** (period picked): every gift type, with or without ads: sales, from an ad click, organic, revenue after
  fees, share of sales and the change against the previous period. Products without a campaign are marked 🌱 No ads,
  so organic sellers stand out. Next to it, **Where sales come from**: a Meta ad click, no ad click (and how much of that
  is products without ads), creator codes.

**Daily:** one row a day with the columns people read: ad spend incl. GST, sales, revenue after fees, profit, real
ROAS, cost per sale, sales from ad clicks, organic sales, visitors, visitor → sale and Birthday / Sorry / I love you
sales. Inputs and helper columns sit in collapsed groups (the + above the columns) for the dashboard's formulas.

**Checkout** (last 7 and last 28 days): a one-line takeaway (how many orders get paid in the Instagram / Facebook browser
vs Chrome / Safari), then per browser and phone: tapped pay, payment window opened, closed it, payment failed, tapped
"Pay in Chrome", **orders opened, orders paid and order → paid** (coloured). The last three come from our payments
table and are the truth. Below: Razorpay's failure reasons, most frequent first.

**Maker steps** (last 28 days): the biggest drop for the top makers at the top, then one heat-mapped table: the share of
people who opened each maker who reached each step (gifts opened by fewer than 10 people are under "Other"), the
biggest drop per maker, and who was stopped at Create (what was missing, or an error).

**Hidden tabs:** Chart data (charts and statistics) and Product data (sales per product per day).

To add these two tabs to a Sheet you already have: paste the new `kholona-dashboard.gs` over the old one in Apps Script,
save, reload the Sheet, then Kholona → Refresh now.

## How the numbers are worked out

| | |
|---|---|
| Ad spend incl. GST | typed spend × (1 + GST). Meta bills 18% GST on top; set GST to 0% in Settings if you claim it back. |
| Revenue after fees | what buyers paid × (1 − Razorpay fee), only for days on or after **Razorpay fee starts on** (Settings, default 27 Dec 2026; earlier sales had no fee). The fee defaults to 2.36% (2% + 18% GST). |
| By campaign (Dashboard) | last 7 days per campaign: spend from E–G (incl. GST), sales matched by gift (Sorry ad → sorry gifts, Birthday ad → birthday gifts, I love you ad → I love you and other gifts), revenue = those sales × that day's revenue after fees per sale (Daily AD–AF), profit (Daily AG–AI), real ROAS, cost per sale. A gift's organic sales count for its campaign. |
| Break-even cost per sale | revenue per sale (last 30 days) × (1 − Razorpay fee): the most a sale may cost in ads incl. GST. Ads Manager's cost per purchase must stay under that ÷ (1 + GST). |
| Weekday averages | profit and sales per weekday over the last 8 full weeks (Chart data Y–AA). |
| Profit | revenue after fees − ad spend incl. GST. Creator payouts are not taken off (see /admin/referrals). |
| Real ROAS | revenue after fees ÷ ad spend incl. GST. Above 1.0x is profit. |
| Sales | paid orders by the India date they were paid. Free-code unlocks are counted separately, never as sales. |
| Sales from ad clicks | the buyer arrived from a Meta ad click and the click was kept. A buyer who saw an ad and typed the URL later shows under "other". |
| Visitors | sessions that viewed a page other than a gift link (no cookies, see migration 0002). |
| Order → paid | orders opened in that period that were paid (at any time since). An order is reused when the buyer taps pay again, so this is per gift, not per tap. |

API behind it: `GET /api/admin/daily?days=120` (JSON, or `&format=csv`) and `POST /api/admin/daily` with
`{ "spend": [{ "date": "2026-11-05", "spend": 812.4, "metaPurchases": 3 }] }`, both with `Authorization: Bearer <REPORT_TOKEN>`.
