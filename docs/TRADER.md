# Trader in Cold Data

## User workflow

Open `#/traders` from Cold Data or the sidebar. The default search returns one profile for each investor with at least **one** recorded purchase or sale matching the selected filters. Choose two or more transactions to select repeated activity. Filters include country, city, area, project, developer, property type, nationality, age range, purchase/sale role, registration years, price, area, contact availability and property/municipality number. `BOTH` requires both a purchase and a sale within the selection.

## Full source coverage

The old result of 199 traders came from the application's 2,262 imported transactions. Its connected feed supplied only a 5,000-row sample, and phone-based eligibility reduced the retained import further. It was not a count of traders across the original database.

Trader now reads a private indexed projection of the original `investor_history` database through an authenticated server-to-server bridge. It does not depend on that import, the current UI page or a 5,000-row ceiling. At the snapshot completed **5 December 2026, 18:57:50 Dubai**:

| Measure | Count |
| --- | ---: |
| Original source records | 17,453,730 |
| Eligible named, non-bank buyer/seller participations | 1,473,895 |
| Investor profiles with one or more participations | 597,016 |
| Profiles with two or more participations | 205,177 |
| Profiles with both purchases and sales | 48,022 |
| Eligible records with a registration date | 76,788 |
| Eligible records without a registration date | 1,397,107 |

These are source-derived profiles and participation records, not a claim that every source row is a transaction or that every profile is a legally verified unique person. Names with conflicting recorded identities are kept separate. Buyer and seller participations can refer to the same market transaction, so their combined values are not market turnover.

The screen and Search worksheet show source coverage and the snapshot timestamp alongside the matching count and displayed page size. The default includes investors without a phone; the contact-availability filter narrows that selection. If the private bridge is unavailable or partly configured, the request returns an explicit error; it never silently replaces the full source with the small import.

This is a versioned snapshot. `scripts/refresh-trader-source.sql` refreshes records, profiles, facets and coverage atomically against one source snapshot after subsequent imports. Run it in a maintenance window on the original source database only. No automatic schedule is installed. Pagination and export reject a changed index generation rather than mixing generations.

The result contains transaction, purchase and sale counts; total recorded value; average AED/ft²; nationality; every known distinct international phone; emails; recorded/calculated age; leading purchase areas; developers; broker; follow-up comment; property numbers; and municipality numbers. Summary figures refer to the matching transactions. Contact values belong to the investor and are not limited to the selected transaction rows.

The owner can edit the broker and comment and flag an investor as a bank. Name matches for `bank` (case-insensitive), `بنك`, and `مصرف`, bank entity classifications and explicit bank flags are excluded on the server from search, counts, profiles and all export modes.

## Excel exports

* **One table:** all matched investors in one XLSX, independent of the visible page.
* **Split tables:** choose 1–10,000 names per independent XLSX. Numbered ZIP batches each contain at most 50,000 investors and 100 workbooks. Choose any displayed batch; every matching investor remains reachable. An investor is never split between files.
* **Individual reports:** one complete XLSX dossier per investor, in numbered ZIP batches of 1–500 investors. The batch selector can jump directly beyond the first 5,000 matches.
* **One investor:** download that investor's dossier from the profile dialog.

Every sheet includes a report title, the applied search, creation date/time in `Asia/Dubai`, file/part details, formatted headings, wrapped cells, numeric formatting, filters and frozen headers. Workbook metadata and the Search sheet retain the creation timestamp. Batch workbooks state their investor range and the total selection. Arabic exports use right-to-left sheets. Phones are stored as strings beginning with `+`; the table export also has a Phones sheet with one number per row. An Identifiers sheet preserves every property/municipality value even if a profile exceeds Excel's cell-length limit. User comments are literal text, including strings starting with `=`.

One-table exports use an Excel streaming writer and 5,000-profile source pages. Contact and identifier rows are temporarily spooled with private permissions, then replayed into secondary sheets and removed. They are not retained as a complete export in function memory. Secondary sheets roll over at Excel's row limit. A split ZIP bounds both records and workbook count; it has no hidden result truncation.

Individual dossiers include Investor, Completed Cycles, Timeline, Unclosed Purchases, Activity and Search sheets. The Excel charts are editable OOXML charts, with data caches and references to their source cells. Charts cover annual purchase/sale counts, annual known values and gross exit-price changes per matched cycle. Undated source activity appears in a separate **Undated / غير مؤرخ** category and remains in transaction totals. Missing dates never enter holding-period or exit-cycle calculations. The individual dossier includes the investor's complete eligible recorded history, even when the search that selected the investor used a narrower year or area filter.

## Calculations and limits

* **Average AED/ft²:** sum of positive known prices divided by the sum of the corresponding known positive areas × 10.76391041671. Missing price/area is excluded from both numerator and denominator. Coverage counts are exported.
* **Holding days:** sale registration date minus the earlier purchase registration date, in calendar days.
* **Property patience index:** arithmetic mean of holding days across unambiguous completed purchase-to-sale cycles for the same investor and property.
* **Gross price gain/loss:** recorded sale price minus recorded purchase price.
* **Exit percentage:** 100 × (sale price − purchase price) / purchase price. The primary average is the arithmetic mean over priced cycles. A separate purchase-value-weighted figure is also exported.
* **Holding description:** short ≤180 days, medium 181–730 days, long >730 days. These are descriptive labels of the observed history, not predictions or psychological judgments.

Property matching uses an exact property ID scoped to its source/country/city, or the complete country + city + area + project + building name + unit tuple. A project, building number or area alone is insufficient. Unknown identifiers, repeated buys, same-day ambiguity, materially different area, and incompatible recorded ownership shares do not produce profits or holding averages. Area tolerance is 2%. When neither ownership share is recorded, the report explicitly identifies that limitation.

An unclosed recorded purchase means **no later sale appears in the available history**. It does not establish current ownership or availability for sale. Gross changes exclude fees, financing, rent and other costs; they are not net investment returns. Missing prices and unknown ages remain blank, not zero.

Age is calculated from a recorded date of birth as of the Dubai report date, or displayed as a reported age with its reference date. Age is never inferred from name, nationality or transaction history.

## Phone and identity handling

`libphonenumber-js` normalizes all supported phone columns and arrays, including Arabic/Persian digits. An explicit phone-country code is preferred; local UAE-format numbers in UAE source records use AE. Bare international codes such as 971, 44 and 961 are retained correctly, including a secondary international number beside a local UAE number. Unknown local-country codes are not guessed. Null values, zero placeholders and impossible numbers are not treated as contact numbers. Source profiles collect both phone columns across their full history; local imports also retain distinct values in `investor_contact_point`. Contact expansion never inflates transaction counts.

The source index groups normalized name and nationality with a recorded source identity where available. A missing identity joins the single compatible identity in that group, while contradictory recorded identities remain separate. Ambiguous records are distinguished by available contacts or their source row key. The opaque stable `src_...` profile key contains no exposed source identity number. An ambiguous identity cannot produce a purchase-to-sale match or holding/return metric.

An exact source investor ID or a compatible name plus an exact known phone/email can identify an existing investor. Shared telephone numbers do not merge different names. If a source transaction has multiple named parties or buyer/seller participations, deterministic participation suffixes retain each party without overwriting another. Reimporting the same party remains idempotent.

## JVT / JVC / RC- land identifiers

For Land/Plot/Arabic land types, the importer and full source index search source property fields and other supplied fields for complete identifiers beginning with `JVT`, `JVC` or `RC-`. They preserve the entire identifier, including suffixes, hyphens and slashes, and expose it as both property number and municipality number. Standalone area names such as `JVC` are not accepted as property identifiers. Structured property-number fields take priority over incidental text. The full index contains 531 JVT, 1,367 JVC and 14 RC- qualifying land participation records at this snapshot.

Both columns appear in Cold Data, Trader and the timeline/export. The shared number filter searches either column, case-insensitively, and accepts a literal partial number; SQL wildcard characters are escaped. Future imports can populate these fields only when the connected feed/file actually supplies the underlying identifiers.

## Access and schema

Existing access boundaries remain in place: subscriber previews use server-side masking, restricted source profiles withhold personal fields, owner-only APIs provide personal reports and notes, and Excel export requires the existing recent MFA verification. Search/export/note activity is audited. Source views are in a private schema, and source RPC execution is granted only to `service_role`. Private application note tables have RLS enabled and no anonymous/authenticated Supabase client policies. Existing denied, suppressed and bank-marked imported identities are mapped back to source keys and excluded too.

Schema version **5** is additive in `server/db.js`. `migrations/20261205_trader_reports.sql` mirrors version 4, and `supabase/migrations/20261205145744_ai_data_trader_source_notes.sql` adds source-keyed notes in the **Ai-data application database** (`nxzdtfryrblkuqozsftp`). Existing rights, suppression, CRM and subscription data are preserved. `scripts/prepare-trader-enrichment.js` prepares additive SQL from authorized exact-ID extracts; it never connects to a database. Its input/output contain personal data and must stay outside Git.

**Different migration target:** files in `supabase/source-migrations/` belong only to the **original source database** (`nfeuoznhaemgrfumrcfb`). They create the private read model and service-only RPCs. Do not run them on the Ai-data application database. The source `investor_history` rows are never modified.

The `ai-data-traders` Edge Function also deploys to the original source project. It accepts only the authenticated `search`, `history`, `facets` and `locate` actions and calls the corresponding allowlisted service RPCs. Configure Vercel production with `TRADER_SOURCE_URL` and a sensitive random `TRADER_SOURCE_TOKEN`; do not place the token in public assets, Git, logs or screenshots. Before deploying the Edge source, replace **all** `__TOKEN_SHA256__` placeholders with the token's SHA-256 hex hash. Its normal Supabase JWT check is disabled because the bridge verifies the private bearer token itself using a constant-time hash comparison. An unauthenticated request returns 401.

The December 2026 backfill verified 2,262 existing source transaction IDs. A source-name reconciliation separated 103 previously combined investor identities across 113 transactions; none had CRM/acquisition/ledger references, the original contacts and every transaction were preserved, and each reassignment is recorded as `TRADER_SOURCE_IDENTITY_SPLIT` with the previous/new investor IDs and source transaction IDs. The count of source transactions remained 2,262. No birth dates or second valid phone numbers were supplied by that source batch, and its two land records contained no qualifying JVT/JVC/RC- identifiers.

Those 199 investors and 563 participations were the old imported subset; they no longer define the production Trader count. The full-source figures above are the current source coverage. Profiles with insufficient dated, unambiguous same-property history show their available transactions without inventing holding periods or profits.

## Verification and deployment

The dedicated Trader/import tests cover filters, default single-participation inclusion, bank exclusion, multi-number contacts, pagination, permissions/MFA, notes, all four export modes, literal Excel strings, chart parts, whole-history calculations, ambiguous property and investor identity, undated chart activity, birth dates, fractional shares and full land identifiers. A lazy 20,010-profile source fixture proves independence from the small imported database, international secondary numbers, source-keyed notes, source outages, complete streaming exports, and direct access to later individual/split export batches. The Arabic browser scenario verifies search, notes persistence, property numbers, split download, investor download and mobile table scrolling. The existing owner Excel/MFA browser scenario also passed.

The complete existing Node test suite had six failures also reproduced on unchanged baseline commit `70b099c` (CRM deduplication expectations, old transfer idempotency calls and missing signup personas). The old import browser scenario targets a file label absent in the current baseline UI. These baseline test issues are outside this feature.

Individual ZIP reports batch database reads for up to 100 investors at a time and serialize files one by one. ZIP batches are bounded as described above. The Vercel API function requests an 800-second maximum for the streaming whole-table export. See [Vercel duration configuration](https://vercel.com/docs/functions/configuring-functions/duration).
