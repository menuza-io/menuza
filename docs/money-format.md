# One money formatter (#197)

`@repo/common/money-format` writes money for every surface: App, Admin, Sites,
Station, the customer app, the regional API's emails and the reports. Callers
pass the amount, the currency and the locale; the package decides decimals,
symbol position and digits. It uses only `Intl.NumberFormat` (cached per
language and currency), so it works in Workers, Node, browsers and Hermes, and
it never throws.

`formatMinor`, `formatMajor`, `formatCompact` / `formatCompactMajor` ("$1.2K"),
`formatDifference` ("+$2.00"), `formatMinorOrFree`, `createMoneyFormatter` /
`createMajorMoneyFormatter`. Options: `isolate` (bidi isolates for an amount
inside an RTL sentence, as `<bdi>`), `fractionDigits` (a unit cost needs more
decimals) and `trimWholeAmounts` ("$5 off").

## The rules

- Decimals come from the currency (USD and SAR 2, JPY 0, KWD 3), not from a
  hard-coded 100.
- **Digits are always Western (0-9), in every language.** Arabic keeps the Arabic
  currency sign and separators of its locale: SAR in `ar` reads "12.50 ر.س.".
  (Decision for the open question: platforms disagree on Arabic-Indic digits by
  default; Sites, the customer app and the regional emails already forced Latin
  digits, and ZATCA and receipts use them.)
- **USD and CAD always read `$12.00`** in every language (never `US$` / `CA$`),
  the rule Sites and Station already had.
- A malformed currency code is the plain number and the code ("12.50 DOLLARS");
  a missing currency is the plain number.
- An order is shown in the currency stored on the order: the caller passes it.
  There is no currency conversion.
- Receipts and ZATCA documents keep their fixed formats. `print-ticket.ts` is
  the one allowed place outside the package that builds a currency
  `Intl.NumberFormat`; `money.ts` only reads a currency's decimals.

## The guard

`packages/common/src/money-format.guard.test.ts` fails when a currency
`Intl.NumberFormat` appears outside the package (and those two files) or a
`formatMoney`-style function is defined beside it. Add a call to the package,
not a formatter.

## Visible differences (from the pull request)

- Station and Arabic: Western digits instead of Arabic-Indic digits.
- Sites (all languages): other currencies now follow the language's pattern;
  dollars are unchanged.
- App Orders, staffing, Print shop, billing invoices, shop orders and similar
  places that always divided by 100 now use the currency's decimals (JPY, KWD).
- Pages that formatted without a locale (domain prices, customer orders) now use
  the interface language; the shop card and invoices no longer force `en-US`.
- The inventory formatter defaulted a missing currency to USD; it now shows the
  plain number.
