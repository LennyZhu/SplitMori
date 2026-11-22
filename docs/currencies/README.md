# Global currency catalog 1.1

Frozen 2026-11-22 from SIX List One (published 2026-09-17). 154 codes: 16 zero, 131 two, 7 three decimal places. Existing 15 precisions and localized labels preserved.

Source: https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
SHA-256: 33139b438657d1cee116ba737807ea71d19d6de4b90f799a09c56f0cc6a1b0ff

Names: Unicode CLDR release-49 zh_Hant_HK inheriting zh_Hant (Unicode-3.0 license: https://www.unicode.org/license.txt). These are localized names, not ISO translations.
https://github.com/unicode-org/cldr/tree/release-49/common/main

The attached exclusion and precision-difference CSVs document policy. VED is excluded as internal-purpose; VES retained. Accounting precision follows SIX, including IQD 3 and MGA/MRU 2. Cash denominations and customary rounding do not change ledger units; splits may not be directly payable with available coins. No exchange rates or automatic cash rounding.

The SQL v15 seed is frozen independently of the runtime catalog. Retired definitions must remain readable; never overwrite an existing code's precision. Future definition changes require a new migration and version-aware backup checks. v1-v14 migration SQL remains unchanged.
