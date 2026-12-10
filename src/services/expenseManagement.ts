import type { ActivityDetail } from "../data/activities.ts";
import type { ExpenseTemplate } from "../data/expenseTemplates.ts";
import type { FinanceExpense } from "../data/finance.ts";
import { merchantPaymentsOf } from "../domain/balance.ts";
import { formatAmount, type Currency } from "../domain/money.ts";
import { createExpenseEditor, hydrateExpenseEditor } from "./expenseEditor.ts";
import type { ActivityExpenseRow } from "./activityDetail.ts";

export type ExpenseOrder = "newest" | "oldest" | "highest" | "lowest";

export function filterExpenses(rows: readonly ActivityExpenseRow[], query: string, payer: string, order: ExpenseOrder) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const term = normalize(query.trim());
  return rows.filter((row) => (!payer || row.payerIds.includes(payer))
    && (!term || normalize(row.name).includes(term) || normalize(row.note ?? "").includes(term)))
    .sort((a, b) => {
      const byDate = b.occurredAt - a.occurredAt || b.sequence - a.sequence;
      switch (order) {
        case "oldest": return -byDate;
        case "highest": return b.effectiveMinor - a.effectiveMinor || byDate;
        case "lowest": return a.effectiveMinor - b.effectiveMinor || byDate;
        default: return byDate;
      }
    });
}

export function templateFields(template: ExpenseTemplate, currency: Currency) {
  const amount = template.amount?.currency === currency ? formatAmount(template.amount) : undefined;
  return { name: template.name, amount: amount?.ok ? amount.value : undefined };
}

export function duplicateExpenseDraft(activity: ActivityDetail, source: FinanceExpense) {
  if (activity.status !== "active" || activity.currency !== source.split.total.currency) return undefined;
  const available = new Set(activity.members.map(({ id }) => id));
  const sourceIds = [
    ...source.split.allocations.map(({ memberId }) => memberId),
    ...merchantPaymentsOf(source).map(({ memberId }) => memberId),
    ...(source.splitInput?.members.map(({ id }) => id) ?? []),
  ];
  const needsReview = sourceIds.some((id) => !available.has(id))
    || (source.splitMode !== "equal" && !source.splitInput);
  const hydrated = hydrateExpenseEditor(activity, source);
  const defaults = createExpenseEditor(activity);
  // Incompatible selections require explicitly choosing both participants and a payer again.
  const editor = needsReview ? {
    ...defaults, finalTotal: hydrated.finalTotal,
    members: defaults.members.map((member) => ({ ...member, included: false })),
  } : hydrated;
  return { name: source.name ?? "", note: source.note ?? "", editor, needsReview };
}
