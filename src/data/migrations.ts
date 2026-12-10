import type { SQLiteConnection } from "./database.ts";

export const multiPayerSchemaVersion = 13;
export const expandedCurrencySchemaVersion = 14;
export const globalCurrencySchemaVersion = 15;

export const migrations = [
  `
  CREATE TABLE activities (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    currency TEXT NOT NULL CHECK (currency IN ('HKD', 'CNY', 'MOP', 'TWD', 'USD', 'JPY')),
    status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
  );

  CREATE TABLE members (
    id TEXT NOT NULL PRIMARY KEY,
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    created_at INTEGER NOT NULL
  );

  CREATE TABLE activity_members (
    activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE RESTRICT,
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE RESTRICT,
    position INTEGER NOT NULL CHECK (position >= 0),
    PRIMARY KEY (activity_id, member_id),
    UNIQUE (activity_id, position)
  );

  CREATE INDEX activity_members_by_member ON activity_members(member_id);
  `,
  `
  CREATE UNIQUE INDEX activities_id_currency ON activities(id, currency);

  CREATE TABLE financial_events (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    id TEXT NOT NULL UNIQUE CHECK (length(trim(id)) > 0),
    activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind IN ('expense', 'merchantRefund', 'memberTransfer')),
    occurred_at INTEGER NOT NULL CHECK (occurred_at BETWEEN 0 AND 9007199254740991),
    UNIQUE (activity_id, id)
  ) STRICT;

  CREATE INDEX financial_events_timeline ON financial_events(activity_id, occurred_at, sequence);

  CREATE TABLE expenses (
    id TEXT NOT NULL PRIMARY KEY,
    activity_id TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'treat', 'individual', 'custom')),
    allocation_version INTEGER NOT NULL CHECK (allocation_version BETWEEN 1 AND 9007199254740991),
    UNIQUE (activity_id, id),
    FOREIGN KEY (activity_id, id) REFERENCES financial_events(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, currency) REFERENCES activities(id, currency) ON UPDATE RESTRICT ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE expense_allocations (
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (expense_id, member_id),
    UNIQUE (expense_id, position),
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE merchant_payments (
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (expense_id, member_id),
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE UNIQUE INDEX merchant_payments_single_payer ON merchant_payments(expense_id);

  CREATE TABLE merchant_refunds (
    id TEXT NOT NULL PRIMARY KEY,
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
    UNIQUE (activity_id, expense_id, id),
    FOREIGN KEY (activity_id, id) REFERENCES financial_events(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, recipient_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE refund_reductions (
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    refund_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (refund_id, member_id),
    FOREIGN KEY (activity_id, expense_id, refund_id)
      REFERENCES merchant_refunds(activity_id, expense_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (expense_id, member_id) REFERENCES expense_allocations(expense_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE member_transfers (
    id TEXT NOT NULL PRIMARY KEY,
    activity_id TEXT NOT NULL,
    from_member_id TEXT NOT NULL,
    to_member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
    CHECK (from_member_id <> to_member_id),
    FOREIGN KEY (activity_id, id) REFERENCES financial_events(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, from_member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, to_member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;
  `,
  `
  CREATE TABLE expense_revisions (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    id TEXT NOT NULL UNIQUE CHECK (length(trim(id)) > 0),
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version BETWEEN 2 AND 9007199254740991),
    occurred_at INTEGER NOT NULL CHECK (occurred_at BETWEEN 0 AND 9007199254740991),
    currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'treat', 'individual', 'custom')),
    allocation_version INTEGER NOT NULL CHECK (allocation_version BETWEEN 1 AND 9007199254740991),
    payer_id TEXT NOT NULL,
    paid_minor INTEGER NOT NULL CHECK (paid_minor = amount_minor),
    reviewed_refund_ids TEXT NOT NULL,
    UNIQUE (expense_id, version),
    UNIQUE (activity_id, id),
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, currency) REFERENCES activities(id, currency) ON UPDATE RESTRICT ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, payer_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE INDEX expense_revisions_timeline ON expense_revisions(activity_id, occurred_at, sequence);

  CREATE TABLE expense_revision_allocations (
    activity_id TEXT NOT NULL,
    revision_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (revision_id, member_id),
    UNIQUE (revision_id, position),
    FOREIGN KEY (activity_id, revision_id) REFERENCES expense_revisions(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  -- A refund can reduce a share introduced by a revision. The ledger checks the share at the event's position.
  CREATE TABLE refund_reductions_v3 (
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    refund_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (refund_id, member_id),
    FOREIGN KEY (activity_id, expense_id, refund_id)
      REFERENCES merchant_refunds(activity_id, expense_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  INSERT INTO refund_reductions_v3 (activity_id, expense_id, refund_id, member_id, amount_minor)
  SELECT activity_id, expense_id, refund_id, member_id, amount_minor FROM refund_reductions;
  DROP TABLE refund_reductions;
  ALTER TABLE refund_reductions_v3 RENAME TO refund_reductions;
  `,
  `
  CREATE TABLE quick_draft (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    id TEXT NOT NULL CHECK (length(trim(id)) > 0),
    created_at INTEGER NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
    updated_at INTEGER NOT NULL CHECK (updated_at BETWEEN created_at AND 9007199254740991),
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    input_json TEXT NOT NULL
  ) STRICT;

  CREATE TABLE quick_history (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(trim(id)) > 0),
    created_at INTEGER NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
    updated_at INTEGER NOT NULL CHECK (updated_at BETWEEN created_at AND 9007199254740991),
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    input_json TEXT NOT NULL,
    result_json TEXT NOT NULL
  ) STRICT;

  CREATE INDEX quick_history_saved_order ON quick_history(created_at DESC, id);
  `,
  `
  CREATE TABLE quick_split_conversions (
    request_id TEXT NOT NULL PRIMARY KEY CHECK (length(trim(request_id)) > 0),
    history_id TEXT NOT NULL UNIQUE CHECK (length(trim(history_id)) > 0),
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL UNIQUE,
    request_json TEXT NOT NULL,
    receipt_json TEXT NOT NULL,
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT
  ) STRICT;
  `,
  `
  CREATE UNIQUE INDEX financial_events_void_target ON financial_events(activity_id, id, kind);

  CREATE TABLE financial_voids (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    id TEXT NOT NULL UNIQUE CHECK (length(trim(id)) > 0),
    activity_id TEXT NOT NULL,
    target_event_id TEXT NOT NULL UNIQUE,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('merchantRefund', 'memberTransfer')),
    occurred_at INTEGER NOT NULL CHECK (occurred_at BETWEEN 0 AND 9007199254740991),
    reason TEXT,
    CHECK (id <> target_event_id),
    FOREIGN KEY (activity_id, target_event_id, target_kind)
      REFERENCES financial_events(activity_id, id, kind) ON DELETE RESTRICT
  ) STRICT;

  CREATE INDEX financial_voids_timeline ON financial_voids(activity_id, occurred_at, sequence);
  `,
  `
  ALTER TABLE expenses ADD COLUMN name TEXT CHECK (name IS NULL OR length(trim(name)) > 0);
  `,
  `
  ALTER TABLE member_transfers ADD COLUMN note TEXT;
  `,
  `
  ALTER TABLE expenses ADD COLUMN expense_date INTEGER CHECK (expense_date BETWEEN 0 AND 9007199254740991);
  ALTER TABLE expenses ADD COLUMN split_input TEXT;
  ALTER TABLE expense_revisions ADD COLUMN name TEXT CHECK (name IS NULL OR length(trim(name)) > 0);
  ALTER TABLE expense_revisions ADD COLUMN expense_date INTEGER CHECK (expense_date BETWEEN 0 AND 9007199254740991);
  ALTER TABLE expense_revisions ADD COLUMN split_input TEXT;
  `,
  `
  ALTER TABLE expense_revisions ADD COLUMN reviewed_refund_ids TEXT NOT NULL DEFAULT '[]';
  `,
  `
  ALTER TABLE merchant_refunds ADD COLUMN note TEXT;
  ALTER TABLE merchant_refunds ADD COLUMN distribution TEXT CHECK (distribution IS NULL OR distribution = 'proportional');
  ALTER TABLE merchant_refunds ADD COLUMN recorded_at INTEGER CHECK (recorded_at BETWEEN 0 AND 9007199254740991);
  `,
  `
  -- Some existing ledgers reached v11 without the v2 single-payer index.
  CREATE UNIQUE INDEX IF NOT EXISTS merchant_payments_single_payer ON merchant_payments(expense_id);
  `,
  `
  ALTER TABLE expense_revision_allocations RENAME TO expense_revision_allocations_v12;
  ALTER TABLE expense_revisions RENAME TO expense_revisions_v12;

  CREATE TABLE expense_revisions (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    id TEXT NOT NULL UNIQUE CHECK (length(trim(id)) > 0),
    activity_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version BETWEEN 2 AND 9007199254740991),
    occurred_at INTEGER NOT NULL CHECK (occurred_at BETWEEN 0 AND 9007199254740991),
    currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'treat', 'individual', 'custom')),
    allocation_version INTEGER NOT NULL CHECK (allocation_version BETWEEN 1 AND 9007199254740991),
    reviewed_refund_ids TEXT NOT NULL,
    name TEXT CHECK (name IS NULL OR length(trim(name)) > 0),
    expense_date INTEGER CHECK (expense_date BETWEEN 0 AND 9007199254740991),
    split_input TEXT,
    UNIQUE (expense_id, version),
    UNIQUE (activity_id, id),
    FOREIGN KEY (activity_id, expense_id) REFERENCES expenses(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, currency) REFERENCES activities(id, currency) ON UPDATE RESTRICT ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE expense_revision_allocations (
    activity_id TEXT NOT NULL,
    revision_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (revision_id, member_id),
    UNIQUE (revision_id, position),
    FOREIGN KEY (activity_id, revision_id) REFERENCES expense_revisions(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE expense_revision_payments (
    activity_id TEXT NOT NULL,
    revision_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (revision_id, member_id),
    FOREIGN KEY (activity_id, revision_id) REFERENCES expense_revisions(activity_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (activity_id, member_id) REFERENCES activity_members(activity_id, member_id) ON DELETE RESTRICT
  ) STRICT;

  INSERT INTO expense_revisions (sequence, id, activity_id, expense_id, version, occurred_at, currency, amount_minor,
    split_mode, allocation_version, reviewed_refund_ids, name, expense_date, split_input)
  SELECT sequence, id, activity_id, expense_id, version, occurred_at, currency, amount_minor, split_mode,
    allocation_version, reviewed_refund_ids, name, expense_date, split_input FROM expense_revisions_v12;
  INSERT INTO expense_revision_allocations (activity_id, revision_id, member_id, amount_minor, position)
  SELECT activity_id, revision_id, member_id, amount_minor, position FROM expense_revision_allocations_v12;
  INSERT INTO expense_revision_payments (activity_id, revision_id, member_id, amount_minor)
  SELECT activity_id, id, payer_id, paid_minor FROM expense_revisions_v12;

  DROP TABLE expense_revision_allocations_v12;
  DROP TABLE expense_revisions_v12;
  CREATE INDEX expense_revisions_timeline ON expense_revisions(activity_id, occurred_at, sequence);
  CREATE INDEX expense_revision_payments_by_activity ON expense_revision_payments(activity_id, revision_id);

  DROP INDEX merchant_payments_single_payer;
  CREATE INDEX merchant_payments_by_activity ON merchant_payments(activity_id, expense_id);
  `,
  `
  -- Rebuild only the parent table so all financial tables keep their original references and rows.
  CREATE TABLE activities_v14 (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    currency TEXT NOT NULL CHECK (currency IN (
      'HKD', 'CNY', 'MOP', 'TWD', 'USD', 'JPY', 'CAD', 'AUD', 'NZD', 'MYR', 'THB', 'PHP', 'KRW', 'SGD', 'VND'
    )),
    status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
  );
  INSERT INTO activities_v14 (id, name, currency, status, created_at, updated_at)
  SELECT id, name, currency, status, created_at, updated_at FROM activities;
  DROP TABLE activities;
  ALTER TABLE activities_v14 RENAME TO activities;
  CREATE UNIQUE INDEX activities_id_currency ON activities(id, currency);
  `,
  `
  CREATE TABLE currency_definitions (
    code TEXT NOT NULL PRIMARY KEY CHECK (length(code) = 3 AND code GLOB '[A-Z][A-Z][A-Z]'),
    minor_digits INTEGER NOT NULL CHECK (minor_digits IN (0, 2, 3))
  ) STRICT;
  INSERT INTO currency_definitions (code, minor_digits) VALUES
    ('AED', 2),
    ('AFN', 2),
    ('ALL', 2),
    ('AMD', 2),
    ('AOA', 2),
    ('ARS', 2),
    ('AUD', 2),
    ('AWG', 2),
    ('AZN', 2),
    ('BAM', 2),
    ('BBD', 2),
    ('BDT', 2),
    ('BHD', 3),
    ('BIF', 0),
    ('BMD', 2),
    ('BND', 2),
    ('BOB', 2),
    ('BRL', 2),
    ('BSD', 2),
    ('BTN', 2),
    ('BWP', 2),
    ('BYN', 2),
    ('BZD', 2),
    ('CAD', 2),
    ('CDF', 2),
    ('CHF', 2),
    ('CLP', 0),
    ('CNY', 2),
    ('COP', 2),
    ('CRC', 2),
    ('CUP', 2),
    ('CVE', 2),
    ('CZK', 2),
    ('DJF', 0),
    ('DKK', 2),
    ('DOP', 2),
    ('DZD', 2),
    ('EGP', 2),
    ('ERN', 2),
    ('ETB', 2),
    ('EUR', 2),
    ('FJD', 2),
    ('FKP', 2),
    ('GBP', 2),
    ('GEL', 2),
    ('GHS', 2),
    ('GIP', 2),
    ('GMD', 2),
    ('GNF', 0),
    ('GTQ', 2),
    ('GYD', 2),
    ('HKD', 2),
    ('HNL', 2),
    ('HTG', 2),
    ('HUF', 2),
    ('IDR', 2),
    ('ILS', 2),
    ('INR', 2),
    ('IQD', 3),
    ('IRR', 2),
    ('ISK', 0),
    ('JMD', 2),
    ('JOD', 3),
    ('JPY', 0),
    ('KES', 2),
    ('KGS', 2),
    ('KHR', 2),
    ('KMF', 0),
    ('KPW', 2),
    ('KRW', 0),
    ('KWD', 3),
    ('KYD', 2),
    ('KZT', 2),
    ('LAK', 2),
    ('LBP', 2),
    ('LKR', 2),
    ('LRD', 2),
    ('LSL', 2),
    ('LYD', 3),
    ('MAD', 2),
    ('MDL', 2),
    ('MGA', 2),
    ('MKD', 2),
    ('MMK', 2),
    ('MNT', 2),
    ('MOP', 2),
    ('MRU', 2),
    ('MUR', 2),
    ('MVR', 2),
    ('MWK', 2),
    ('MXN', 2),
    ('MYR', 2),
    ('MZN', 2),
    ('NAD', 2),
    ('NGN', 2),
    ('NIO', 2),
    ('NOK', 2),
    ('NPR', 2),
    ('NZD', 2),
    ('OMR', 3),
    ('PAB', 2),
    ('PEN', 2),
    ('PGK', 2),
    ('PHP', 2),
    ('PKR', 2),
    ('PLN', 2),
    ('PYG', 0),
    ('QAR', 2),
    ('RON', 2),
    ('RSD', 2),
    ('RUB', 2),
    ('RWF', 0),
    ('SAR', 2),
    ('SBD', 2),
    ('SCR', 2),
    ('SDG', 2),
    ('SEK', 2),
    ('SGD', 2),
    ('SHP', 2),
    ('SLE', 2),
    ('SOS', 2),
    ('SRD', 2),
    ('SSP', 2),
    ('STN', 2),
    ('SVC', 2),
    ('SYP', 2),
    ('SZL', 2),
    ('THB', 2),
    ('TJS', 2),
    ('TMT', 2),
    ('TND', 3),
    ('TOP', 2),
    ('TRY', 2),
    ('TTD', 2),
    ('TWD', 2),
    ('TZS', 2),
    ('UAH', 2),
    ('UGX', 0),
    ('USD', 2),
    ('UYU', 2),
    ('UZS', 2),
    ('VES', 2),
    ('VND', 0),
    ('VUV', 0),
    ('WST', 2),
    ('XAF', 0),
    ('XCD', 2),
    ('XCG', 2),
    ('XOF', 0),
    ('XPF', 0),
    ('YER', 2),
    ('ZAR', 2),
    ('ZMW', 2),
    ('ZWG', 2);
  CREATE TABLE activities_v15 (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    currency TEXT NOT NULL REFERENCES currency_definitions(code) ON DELETE RESTRICT,
    status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
  );
  INSERT INTO activities_v15 (id, name, currency, status, created_at, updated_at)
  SELECT id, name, currency, status, created_at, updated_at FROM activities;
  DROP TABLE activities;
  ALTER TABLE activities_v15 RENAME TO activities;
  CREATE UNIQUE INDEX activities_id_currency ON activities(id, currency);
  `,
  `
  ALTER TABLE expenses ADD COLUMN note TEXT CHECK (note IS NULL OR length(note) <= 500);
  ALTER TABLE expense_revisions ADD COLUMN note TEXT CHECK (note IS NULL OR length(note) <= 500);
  CREATE TABLE expense_templates (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
    amount_minor INTEGER CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    currency TEXT REFERENCES currency_definitions(code) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL CHECK (created_at BETWEEN 0 AND 8640000000000000),
    updated_at INTEGER NOT NULL CHECK (updated_at BETWEEN created_at AND 8640000000000000),
    CHECK ((amount_minor IS NULL) = (currency IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX expense_templates_content
    ON expense_templates(name COLLATE NOCASE, coalesce(currency, ''), coalesce(amount_minor, -1));
  CREATE INDEX expense_templates_recent ON expense_templates(updated_at DESC, id);
  `,
] as const;

export async function applyMigration(
  connection: Pick<SQLiteConnection, "execAsync" | "getFirstAsync">, index: number,
) {
  // Early installations already ran v3 without the refund-review column.
  if (index === 9 && await connection.getFirstAsync(
    "SELECT name FROM pragma_table_info('expense_revisions') WHERE name = 'reviewed_refund_ids'",
  )) return;
  const before = index === globalCurrencySchemaVersion - 1
    ? await connection.getFirstAsync<{ count: number }>("SELECT COUNT(*) AS count FROM activities") : null;
  await connection.execAsync(migrations[index]);
  if (index === globalCurrencySchemaVersion - 1) {
    const after = await connection.getFirstAsync<{ count: number }>("SELECT COUNT(*) AS count FROM activities");
    const integrity = await connection.getFirstAsync<{ integrity_check: string }>("PRAGMA integrity_check");
    if (before?.count !== after?.count || integrity?.integrity_check !== "ok"
      || await connection.getFirstAsync("PRAGMA foreign_key_check")) throw new Error("Global currency migration validation failed");
  }
  if (index === expandedCurrencySchemaVersion - 1 && await connection.getFirstAsync("PRAGMA foreign_key_check")) {
    throw new Error("Foreign key check failed after the currency migration");
  }
}
