# Trader in Cold Data

## User workflow

Open `#/traders` from Cold Data or the sidebar. The search returns one row for each investor with at least two transactions matching the selected filters. Filters include country, city, area, project, developer, property type, nationality, age range, purchase/sale role, registration years, price, area, contact availability and property/municipality number. `BOTH` requires both a purchase and a sale within the selection.

The result contains transaction, purchase and sale counts; total recorded value; average AED/ft²; nationality; every known distinct international phone; emails; recorded/calculated age; leading purchase areas; developers; broker; follow-up comment; property numbers; and municipality numbers. Summary figures refer to the matching transactions. Contact values belong to the investor and are not limited to the selected transaction rows.

The owner can edit the broker and comment and flag an investor as a bank. Name matches for `bank` (case-insensitive), `بنك`, and `مصرف`, bank entity classifications and explicit bank flags are excluded on the server from search, counts, profiles and all export modes.

## Excel exports

* **One table:** all matched investors in one XLSX, independent of the visible page.
* **Split tables:** choose 1–10,000 names per independent XLSX; download the workbooks together in a ZIP. An investor is never split between files.
* **Individual reports:** one complete XLSX dossier per matching investor in a ZIP.
* **One investor:** download that investor's dossier from the profile dialog.

Every sheet includes a report title, the applied search, creation date/time in `Asia/Dubai`, file/part details, formatted headings, wrapped cells, numeric formatting, filters and frozen headers. Workbook metadata and the Search sheet retain the creation timestamp. Arabic exports use right-to-left sheets. Phones are stored as strings beginning with `+`; the table export also has a Phones sheet with one number per row. User comments are literal text, including strings starting with `=`.

Individual dossiers include Investor, Completed Cycles, Timeline, Unclosed Purchases, Activity and Search sheets. The Excel charts are editable OOXML charts, with data caches and references to their source cells. Charts cover annual purchase/sale counts, annual known values and gross exit-price changes per matched cycle. The individual dossier includes the investor's complete eligible recorded history, even when the search that selected the investor used a narrower year or area filter.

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

`libphonenumber-js` normalizes all supported phone columns and arrays, including Arabic/Persian digits. An explicit phone-country code is preferred; local UAE-format numbers in UAE source records use AE. Unknown local-country codes are not guessed. Null values, zero placeholders and impossible numbers are not treated as contact numbers. All distinct valid values are stored in `investor_contact_point`; a separate contact lookup avoids inflating transaction counts.

An exact source investor ID or a compatible name plus an exact known phone/email can identify an existing investor. Shared telephone numbers do not merge different names. If a source transaction has multiple named parties or buyer/seller participations, deterministic participation suffixes retain each party without overwriting another. Reimporting the same party remains idempotent.

## JVT / JVC / RC- land identifiers

For Land/Plot/Arabic land types, the importer searches source property fields and other supplied fields for complete identifiers beginning with `JVT`, `JVC` or `RC-`. It preserves the entire identifier, including suffixes, hyphens and slashes, and saves it as both property number and municipality number. Standalone area names such as `JVC` are not accepted as property identifiers. Structured property-number fields take priority over incidental text.

Both columns appear in Cold Data, Trader and the timeline/export. The shared number filter searches either column, case-insensitively, and accepts a literal partial number; SQL wildcard characters are escaped. Future imports can populate these fields only when the connected feed/file actually supplies the underlying identifiers.

## Access and schema

Existing access boundaries remain in place: subscriber previews use server-side masking, restricted contacts withhold personal fields, owner-only APIs provide personal reports and notes, and Excel export requires the existing recent MFA verification. Search/export/note activity is audited. The two new private tables have RLS enabled and no anonymous/authenticated Supabase client policies.

Schema version 4 is additive in `server/db.js`. `migrations/20261205_trader_reports.sql` mirrors it for PostgreSQL. Existing rights, suppression, CRM and subscription data are preserved. `scripts/prepare-trader-enrichment.js` prepares additive SQL from authorized exact-ID extracts; it never connects to a database. Its input/output contain personal data and must stay outside Git.

The December 2026 backfill verified 2,262 existing source transaction IDs. A source-name reconciliation separated 103 previously combined investor identities across 113 transactions; none had CRM/acquisition/ledger references, the original contacts and every transaction were preserved, and each reassignment is recorded as `TRADER_SOURCE_IDENTITY_SPLIT` with the previous/new investor IDs and source transaction IDs. The count of source transactions remained 2,262. No birth dates or second valid phone numbers were supplied by that source batch, and its two land records contained no qualifying JVT/JVC/RC- identifiers.

At verification, the default Trader filter returned 199 investors and 563 participations (311 purchases, 252 sales). Fourteen investors had an unambiguous completed same-property cycle available for holding/exit calculations. Other profiles display the available timeline and state when completed-cycle data is insufficient.

## Verification and deployment

The dedicated Trader/import tests cover filters, bank exclusion, multi-number contacts, pagination, permissions/MFA, notes, all four export modes, literal Excel strings, chart parts, whole-history calculations, ambiguous property identity, birth dates, fractional shares and full land identifiers. The Arabic browser scenario verifies search, notes persistence, property numbers, split download, investor download and mobile table scrolling. The existing owner Excel/MFA browser scenario also passed.

The complete existing Node test suite had six failures also reproduced on unchanged baseline commit `70b099c` (CRM deduplication expectations, old transfer idempotency calls and missing signup personas). The old import browser scenario targets a file label absent in the current baseline UI. These baseline test issues are outside this feature.

Individual ZIP reports batch database reads for up to 100 investors at a time. Files are serialized one by one into the ZIP. The Vercel API function has a 300-second maximum for larger authorized exports. See [Vercel duration configuration](https://vercel.com/docs/functions/configuring-functions/duration).
