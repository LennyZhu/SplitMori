import type { LocalDatabase } from "./database.ts";
import { isCurrency, validateMoney, type Money } from "../domain/money.ts";

export type ExpenseTemplate = {
  id: string;
  name: string;
  amount: Money | undefined;
  createdAt: number;
  updatedAt: number;
};

type Row = { id: string; name: string; amountMinor: number | null; currency: string | null; createdAt: number; updatedAt: number };
const columns = "id, name, amount_minor AS amountMinor, currency, created_at AS createdAt, updated_at AS updatedAt";

function checkedName(raw: string) {
  const name = raw.trim();
  if (!name || Array.from(name).length > 160) throw new Error("Invalid template name");
  return name;
}

export function createExpenseTemplateRepository(db: LocalDatabase) {
  return {
    list: () => db.read(async (tx): Promise<ExpenseTemplate[]> => {
      const rows = await tx.getAllAsync<Row>(`SELECT ${columns} FROM expense_templates ORDER BY updated_at DESC, id`);
      return rows.map(({ currency, amountMinor, ...row }) => ({
        ...row, amount: isCurrency(currency) && amountMinor !== null ? { currency, amountMinor } : undefined,
      }));
    }),
    create(id: string, rawName: string, amount?: Money, now = Date.now()) {
      const name = checkedName(rawName);
      if (amount && validateMoney(amount, "total")) throw new Error("Invalid template amount");
      return db.write(async (tx) => {
        const result = await tx.runAsync(`INSERT INTO expense_templates
          (id, name, amount_minor, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT DO NOTHING`, id, name, amount?.amountMinor ?? null, amount?.currency ?? null, now, now);
        if (result.changes) return "created";
        const match = await tx.getFirstAsync<{ id: string }>(`SELECT id FROM expense_templates
          WHERE name = ? COLLATE NOCASE AND amount_minor IS ? AND currency IS ?`,
        name, amount?.amountMinor ?? null, amount?.currency ?? null);
        if (!match) throw new Error("Template ID conflict");
        return "existing";
      });
    },
    rename(id: string, rawName: string, now = Date.now()) {
      const name = checkedName(rawName);
      return db.write(async (tx) => {
        const result = await tx.runAsync("UPDATE expense_templates SET name = ?, updated_at = max(updated_at, ?) WHERE id = ?", name, now, id);
        if (!result.changes) throw new Error("Template not found");
      });
    },
    remove: (id: string) => db.write(async (tx) => {
      await tx.runAsync("DELETE FROM expense_templates WHERE id = ?", id);
    }),
  };
}
