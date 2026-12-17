# Sample files

**`future_builds_simulated.csv`** — simulated Future Build Capacity (BR-100) that you can upload to try the supply-over-time views. Synthetic, made from
the reference network in `backend/data`; nothing here is licensed or real.

- **What it is:** 41 scheduled upgrades on owned, consortium and IRU **wet** segments of 21 cables (never an NDA cable), with extra on East Asia Crossing (10 builds) and City to City (9), where three segments get a second, later build so their supply steps up twice, sized from 200G to 2T, spread over the
  four quarters after 2026-Q4 (2027-Q1 to 2027-Q4), some dated by month and some by quarter, about half with part of the build reserved.
- **How to load it:** RouteForecaster or RouteBuilder → *Ref data* → **Future builds** → **Upload file**. It merges by segment and timeframe, so loading it twice changes nothing.
- **Columns:** the upload reads `Segment, Build Capacity, Amount Reserved, Timeframe` (capacity in Tbps). `Cable, Ownership, Route, Size` are only there so you can see which
  segment each row is; the upload ignores them. The segment ids must exist in the network you upload to.
- **Regenerate it** (the dates are counted from today): `python3 backend/scripts/make_future_builds_csv.py docs/routeforecaster/samples/future_builds_simulated.csv`.
- **The same rows have their own buttons:** *Settings → Simulated future builds → Load / Reload / Remove simulated builds*. They are separate from *Simulated demand*: neither set of buttons touches the other, and builds you entered or uploaded yourself are never touched (simulated ones are tagged `sample-data`).
