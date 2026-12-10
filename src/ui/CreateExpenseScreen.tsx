import { ExpenseTemplatesEntry, ExpenseTemplatesSheet } from "./ExpenseTemplatesSheet.tsx";
import { duplicateExpenseDraft, templateFields } from "../services/expenseManagement.ts";
import { loadExpenseDetail } from "../services/expenseDetail.ts";
import { amountPlaceholder as currencyPlaceholder } from "../domain/currencies.ts";
import { formatUiCount, formatUiDate } from "../services/localizedCopy.ts";
import type { Copy } from "../services/localizedCopy.ts";
import { useCopy } from "./useCopy.ts";
import { uuid } from "expo";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  ActivityIndicator, Alert, BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Switch, Text, TextInput, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createActivityRepository, type ActivityDetail } from "../data/activities.ts";
import { getLocalDatabase } from "../data/database.ts";
import { createFinanceRepository, type FinanceExpense } from "../data/finance.ts";
import { merchantPaymentsOf } from "../domain/balance.ts";
import { parseAmount } from "../domain/money.ts";
import type { DomainErrorCode } from "../domain/result.ts";
import {
  calculateExpenseSplit, createExpenseEditor, expenseDateInput, expenseDateTimestamp, expenseSplitUnchanged,
  hydrateExpenseEditor, inspectExpensePayments, prepareExpenseEdit, prepareNewExpense, type ExpenseEditorState, type PaymentRow,
} from "../services/expenseEditor.ts";
import { lockedAdvancedField, type EditorField, type EditorMember } from "../services/quickSplitEditor.ts";
import { formatResultMoney } from "../services/quickSplitResult.ts";
import { hasVerifiedProAccess } from "../services/storeKitExpo.ts";
import { SplitModeSelector } from "./SplitModeSelector.tsx";
import { usePro, useProSnapshot } from "./ProContext.ts";
import { AdvancedChargeFields, AdvancedMethodFields } from "./AdvancedSplitFields.tsx";
import { advancedEditorMessage, advancedSplitCopy } from "./advancedSplitCopy.ts";
import { merchantPaymentCopy, merchantPaymentError } from "./merchantPaymentCopy.ts";
import { validationMessage } from "./splitEditorMessages.ts";
import { colors, Icon } from "./visuals.tsx";

type FormSection = "basic" | "total" | "members" | "payer" | "details" | "date";
const editorSections: Record<EditorField, FormSection> = {
  currency: "total", finalTotal: "total", members: "members", hostId: "members", coverAmount: "members",
  coverPercentage: "members", personalAmount: "members", sharedAmount: "members", sharedMembers: "members",
  merchantPayerId: "payer", subtotal: "details", discount: "details", serviceFee: "details",
  hosts: "members", items: "members", custom: "members", chargeDistribution: "details",
};

function storageMessage(t: Copy, code: DomainErrorCode) {
  switch (code) {
    case "ACTIVITY_COMPLETED": return t("活動已完成，請先重新開啟再新增費用。");
    case "EXPENSE_EDIT_LIMIT": return t("目前有多於一個進行中的活動。請先完成其他活動或確認 Pro 狀態。");
    case "ACTIVITY_NOT_FOUND": return t("找不到這個活動。");
    case "MEMBER_NOT_PARTICIPATING": return t("活動成員資料已變更，請返回活動詳情後再試。");
    case "CURRENCY_MISMATCH": return t("活動幣種已變更，請返回活動詳情後再試。");
    case "TRANSFER_EXCEEDS_BALANCE": return t("所選日期會令已記錄的還款與帳本不符，請核對費用日期。");
    case "AMOUNT_OVERFLOW": return t("活動帳本的金額超出上限，請核對後再試。");
    case "EVENT_ID_CONFLICT": return t("儲存請求與已有費用不符，請返回活動詳情核對。");
    default: return t("未能儲存費用，請核對資料後再試。");
  }
}

function ErrorText({ message }: { message?: string }) {
  return message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null;
}

function Card({ title, children, onLayout, plain = false }: {
  title?: string; children: ReactNode; onLayout?: (y: number) => void; plain?: boolean;
}) {
  return (
    <View style={plain ? styles.field : styles.card} onLayout={onLayout && (({ nativeEvent }) => onLayout(nativeEvent.layout.y))}>
      {title && <Text accessibilityRole="header" style={styles.heading}>{title}</Text>}
      {children}
    </View>
  );
}

function AmountField({ label, value, onChange, placeholder, error, onFocus }: {
  label: string; value: string; onChange: (value: string) => void; placeholder: string; error?: string; onFocus: () => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} onFocus={onFocus}
        placeholder={placeholder} placeholderTextColor={colors.muted} keyboardType="decimal-pad" style={styles.input} />
      <ErrorText message={error} />
    </View>
  );
}

function Option({ label, selected, onPress, multiple = false }: {
  label: string; selected: boolean; onPress: () => void; multiple?: boolean;
}) {
  return (
    <Pressable accessibilityRole={multiple ? "checkbox" : "radio"} accessibilityState={{ checked: selected }} onPress={onPress}
      style={[styles.option, selected && styles.selectedOption]}>
      {selected && <Icon name="check" size={15} />}
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

type EditExpenseForm = {
  readonly activity: ActivityDetail;
  readonly original: FinanceExpense;
  readonly originalDate: number;
  readonly name: string;
  readonly hidden: boolean;
  readonly onPreview: (proposed: FinanceExpense) => Promise<string | undefined>;
};

export function CreateExpenseScreen({ activityId, onBack, onSaved, edit, duplicateId }: {
  activityId: string; duplicateId?: string; onBack: () => void;
} & ({ onSaved: () => void; edit?: never } | { onSaved?: never; edit: EditExpenseForm })) {
  const t = useCopy();
  const { hasProAccess, openPro } = usePro();
  const pro = useProSnapshot();
  const { language } = t;
  const paymentCopy = merchantPaymentCopy(language);
  const [activity, setActivity] = useState<ActivityDetail | null | undefined>(edit?.activity);
  const [initial] = useState(() => edit && hydrateExpenseEditor(edit.activity, edit.original));
  const [editor, setEditor] = useState<ExpenseEditorState | undefined>(initial);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState(edit?.name ?? "");
  const [note, setNote] = useState(edit?.original.note ?? "");
  const [showTemplates, setShowTemplates] = useState(false);
  const [needsCopyReview, setNeedsCopyReview] = useState(false);
  const [savedNext, setSavedNext] = useState(false);
  const [openedAt, setOpenedAt] = useState(() => edit ? new Date(edit.originalDate) : new Date());
  const [date, setDate] = useState(() => expenseDateInput(openedAt));
  const [dateEditing, setDateEditing] = useState(false);
  const [showPayers, setShowPayers] = useState(false);
  const [openPaymentRow, setOpenPaymentRow] = useState<number>();
  const [showDetails, setShowDetails] = useState(initial?.chargeMode === "details");
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [id, setId] = useState(() => edit?.original.id ?? uuid.v4());
  const mounted = useRef(false);
  const pending = useRef(false);
  const committedId = useRef<string>(undefined);
  const offsets = useRef<Partial<Record<FormSection, number>>>({});
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const { top } = useSafeAreaInsets();

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const db = await getLocalDatabase();
      if (duplicateId) {
        const source = await loadExpenseDetail(activityId, duplicateId, db);
        const draft = source && duplicateExpenseDraft(source.activity, source.expense);
        if (!mounted.current) return;
        if (!source || !draft) { setLoadError(true); return; }
        setActivity(source.activity);
        setName(draft.name);
        setNote(draft.note);
        setEditor(draft.editor);
        setShowDetails(draft.editor.chargeMode === "details");
        setNeedsCopyReview(draft.needsReview);
        return;
      }
      const result = await createActivityRepository(db).getActivity(activityId);
      if (!mounted.current) return;
      setActivity(result);
      if (result?.status === "active") setEditor(createExpenseEditor(result));
    } catch {
      if (mounted.current) setLoadError(true);
    }
  }, [activityId, duplicateId]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const isEditing = edit !== undefined;
  const hidden = edit?.hidden ?? false;
  useEffect(() => { if (!isEditing) void load(); }, [load, isEditing]);

  const close = useCallback(() => {
    if (pending.current) return;
    if (!dirty) { onBack(); return; }
    Alert.alert(isEditing ? t("放棄更正？") : t("放棄這筆費用？"), t("尚未儲存的輸入將會清除。"), [
      { text: t("繼續編輯"), style: "cancel" }, { text: t("放棄"), style: "destructive", onPress: onBack },
    ]);
  }, [dirty, isEditing, onBack]);

  useEffect(() => {
    if (hidden) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => sub.remove();
  }, [close, hidden]);

  function revealInput() {
    const input = TextInput.State.currentlyFocusedInput();
    if (input) scroll.current?.scrollResponderScrollNativeHandleToKeyboard(input, 74, true);
  }

  useEffect(() => {
    if (Platform.OS !== "ios" || hidden) return;
    const sub = Keyboard.addListener("keyboardDidShow", revealInput);
    return () => sub.remove();
  }, [hidden]);

  function onInputFocus() {
    if (Platform.OS === "ios" && Keyboard.isVisible()) requestAnimationFrame(revealInput);
  }

  function markDirty() {
    setDirty(true);
    setSavedNext(false);
    setSaveError(undefined);
  }

  function updateEditor(patch: Partial<ExpenseEditorState>) {
    markDirty();
    setEditor((current) => current && { ...current, ...patch });
  }

  function setField<K extends keyof ExpenseEditorState>(field: K, value: ExpenseEditorState[K]) {
    updateEditor({ [field]: value });
  }

  function setMember(member: EditorMember, update: Partial<EditorMember>) {
    if (editor) setField("members", editor.members.map((row) => row.id === member.id ? { ...row, ...update } : row));
  }

  const occurredAt = expenseDateTimestamp(date, openedAt);
  const preservedSplit = edit && initial && editor && expenseSplitUnchanged(initial, editor) ? edit.original.split : undefined;
  const preview = editor && !preservedSplit ? calculateExpenseSplit(editor, pro.hasProAccess) : undefined;
  const split = preservedSplit ?? (preview?.ok ? preview.value.snapshot.split : undefined);
  const payer = editor?.members.find((member) => member.id === editor.merchantPayerId);
  const rows = editor?.paymentRows;
  const originalIsMultiple = edit ? merchantPaymentsOf(edit.original).length > 1 : false;
  const needsVerifiedPro = rows !== undefined || originalIsMultiple;
  const receipt = editor && !split ? parseAmount(editor.finalTotal.trim(), editor.currency) : undefined;
  const billTotal = split?.total ?? (receipt?.ok ? receipt.value : undefined);
  const payment = editor && inspectExpensePayments(editor, billTotal);
  const remaining = payment?.remainingMinor;
  const multiBlocked = needsVerifiedPro && (pro.status !== "pro" || (rows !== undefined && !payment?.result.ok));
  const error = preview?.ok === false ? preview.error : undefined;
  const participants = editor?.members.filter(({ included }) => included) ?? [];
  const formReady = !!(activity && editor);
  const details = editor?.chargeMode === "details";

  function fieldError(field: EditorField, memberId?: string) {
    return attempted && error?.field === field && error.memberId === memberId
      ? advancedEditorMessage(error, language, editor?.customKind === "percentage") ?? validationMessage(t, error)
      : undefined;
  }

  const offset = (section: FormSection) => (y: number) => { offsets.current[section] = y; };

  function focusSection(section: FormSection) {
    if (section === "details") setShowDetails(true);
    requestAnimationFrame(() => scroll.current?.scrollTo({ y: Math.max(0, (offsets.current[section] ?? 0) - 8) }));
  }

  function startMultiple() {
    if (!editor) return;
    if (!hasVerifiedProAccess()) {
      Alert.alert(paymentCopy.multiple, paymentCopy.proRequired, [
        { text: paymentCopy.cancel, style: "cancel" }, { text: paymentCopy.learn, onPress: () => openPro() },
      ]);
      return;
    }
    setOpenPaymentRow(undefined);
    setShowPayers(false);
    setField("paymentRows", [{ memberId: editor.merchantPayerId ?? "", amount: "" }, { memberId: "", amount: "" }]);
  }

  function editPaymentRow(index: number, patch: Partial<PaymentRow>) {
    if (rows) setField("paymentRows", rows.map((row, at) => at === index ? { ...row, ...patch } : row));
  }

  async function save(addAnother = false) {
    if (!activity || !editor || pending.current || committedId.current === id) return;
    Keyboard.dismiss();
    setAttempted(true);
    setSaveError(undefined);
    if (needsVerifiedPro && !hasVerifiedProAccess()) {
      setSaveError(paymentCopy.proRequired);
      focusSection("payer");
      return;
    }
    const locked = lockedAdvancedField(editor, hasProAccess());
    if (locked) {
      setSaveError(advancedSplitCopy(language).locked);
      focusSection(editorSections[locked]);
      return;
    }
    if (!name.trim() || occurredAt === undefined) {
      if (edit && name.trim()) {
        focusSection("date");
      } else focusSection("basic");
      return;
    }

    const expense = edit && initial ? prepareExpenseEdit(edit.original, initial, editor, name, occurredAt)
      : prepareNewExpense(id, name, editor);
    if (!expense.ok) {
      focusSection(error ? editorSections[error.field] : "payer");
      return;
    }

    pending.current = true;
    setSaving(true);
    try {
      if (edit) {
        const message = await edit.onPreview({ ...expense.value, note: note.trim() });
        if (mounted.current) setSaveError(message);
        return;
      }
      const repository = createFinanceRepository(await getLocalDatabase(), hasProAccess, hasVerifiedProAccess);
      const result = await repository.createExpense(activityId, occurredAt, { ...expense.value, ...(note.trim() ? { note: note.trim() } : {}) });
      if (!mounted.current) return;
      if (result.ok) {
        committedId.current = id;
        if (!addAnother) { onSaved?.(); return; }
        const next = new Date();
        setId(uuid.v4());
        setOpenedAt(next);
        setDate(expenseDateInput(next));
        setDateEditing(false);
        setEditor(createExpenseEditor(activity));
        setName("");
        setNote("");
        setAttempted(false);
        setShowDetails(false);
        setShowPayers(false);
        setOpenPaymentRow(undefined);
        setDirty(false);
        setNeedsCopyReview(false);
        setSavedNext(true);
        scroll.current?.scrollTo({ y: 0, animated: false });
      }
      else setSaveError(result.error.field === "merchantPayment" ? merchantPaymentError(result.error.code, paymentCopy)
        : result.error.code === "PRO_REQUIRED" ? advancedSplitCopy(language).locked : storageMessage(t, result.error.code));
    } catch {
      if (mounted.current) setSaveError(edit ? t("未能讀取更正預覽，請重試。") : storageMessage(t, "FINANCE_STORAGE_ERROR"));
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const placeholder = activity ? currencyPlaceholder(activity.currency) : "0";
  const money = (minor: number | bigint) => activity ? formatResultMoney(activity.currency, minor) : "";
  const shares = new Map(split?.allocations.map(({ memberId, amountMinor }) => [memberId, amountMinor]));
  const total = split && money(split.total.amountMinor);

  function amountField(
    field: "coverAmount" | "coverPercentage" | "sharedAmount" | "subtotal" | "discount" | "serviceFee",
    label: string,
  ) {
    if (!editor) return null;
    return <AmountField label={label} value={editor[field]} onChange={(value) => setField(field, value)}
      placeholder={field === "coverPercentage" ? "0–100" : placeholder} error={fieldError(field)} onFocus={onInputFocus} />;
  }

  const dateField = (
    <View style={styles.field}>
      <Text style={styles.label}>{t("費用日期")}</Text>
      {dateEditing ? (
        <>
          <TextInput accessibilityLabel={t("費用日期，年、月、日")} value={date} autoFocus selectTextOnFocus
            onChangeText={(value) => { setDate(value); markDirty(); }} onFocus={onInputFocus}
            onBlur={() => { if (occurredAt !== undefined) setDateEditing(false); }}
            keyboardType={Platform.OS === "ios" ? "numbers-and-punctuation" : "default"}
            returnKeyType="done" maxLength={10} placeholder="YYYY-MM-DD" style={styles.input} />
          <Text style={styles.caption}>{t("格式為 YYYY-MM-DD。")}</Text>
        </>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel={t("更改費用日期")} style={styles.picker} onPress={() => setDateEditing(true)}>
          <Text style={[styles.inputText, styles.fill]}>{occurredAt === undefined ? date : formatUiDate(t, occurredAt)}</Text>
          <Icon name="down" size={17} />
        </Pressable>
      )}
      <ErrorText message={attempted && occurredAt === undefined ? t("請輸入有效的費用日期。") : undefined} />
    </View>
  );

  return (
    <KeyboardAvoidingView style={hidden ? styles.hidden : styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={top}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("返回活動詳情")} disabled={saving} onPress={close} style={styles.headerSide}>
          <Icon name="back" size={23} />
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>{edit ? t("編輯費用") : t("新增費用")}</Text>
        {edit ? <View style={styles.headerSide} /> : <Pressable accessibilityRole="button" disabled={saving} onPress={close} style={[styles.headerSide, styles.headerRight]}>
          <Text style={styles.cancel}>{t("取消")}</Text>
        </Pressable>}
      </View>
      <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" pointerEvents={saving ? "none" : "auto"}>
        {loadError ? (
          <Card>
            <ErrorText message={t("未能讀取活動，請重試。")} />
            <Pressable accessibilityRole="button" onPress={() => { void load(); }} style={styles.picker}>
              <Text style={styles.label}>{t("重新讀取")}</Text>
            </Pressable>
          </Card>
        ) : activity === undefined ? <ActivityIndicator accessibilityLabel={t("正在讀取活動")} color={colors.ink} />
          : !formReady ? <ErrorText message={activity ? storageMessage(t, "ACTIVITY_COMPLETED") : storageMessage(t, "ACTIVITY_NOT_FOUND")} /> : null}

        {activity && editor && (
          <>
            {edit ? <View style={styles.notice}>
              <Text style={styles.caption}>{t("更正會另存新版本。提交前請核對這筆費用及整個活動的結算變化。")}</Text>
              {!edit.original.splitInput && <Text style={styles.caption}>
                {t("舊記錄僅保留分攤結果。若要更改分帳，請按實際帳單核對及補填相關明細。") + "              "}
              </Text>}
            </View> : <View style={styles.context}>
              <Text style={[styles.caption, styles.fill]}>{t("活動 · {0}", activity.name)}</Text>
              <Text style={[styles.caption, styles.badge]}>{t("進行中 ·") + " "}{activity.currency}</Text>
            </View>}

            {!edit && <ExpenseTemplatesEntry onPress={() => setShowTemplates(true)} />}

            <Card onLayout={offset("basic")} plain={isEditing}>
              <View style={styles.field}>
                <Text style={styles.label}>{t("費用名稱 *")}</Text>
                {needsCopyReview && <Text accessibilityRole="alert" style={styles.inputText}>{t("請重新選擇分攤成員及付款人。")}</Text>}
                {savedNext && <Text accessibilityLiveRegion="polite" style={styles.inputText}>{t("費用已儲存，可新增下一筆。")}</Text>}
                <TextInput accessibilityLabel={t("費用名稱")} value={name} onChangeText={(value) => { setName(value); markDirty(); }}
                  placeholder={t("輸入費用名稱")} placeholderTextColor={colors.muted} onFocus={onInputFocus} style={styles.input} />
                <ErrorText message={attempted && !name.trim() ? t("請輸入費用名稱。") : undefined} />
              </View>
                <TextInput accessibilityLabel={t("備註（選填）")} placeholder={t("備註（選填）")} placeholderTextColor={colors.muted}
                  value={note} maxLength={500} multiline onFocus={onInputFocus} style={styles.input}
                  onChangeText={(value) => { setNote(value); markDirty(); }} />
              {!edit && dateField}
            </Card>

            <Card title={t("實際帳單總額 *")} onLayout={offset("total")} plain={isEditing}>
              <View style={[styles.picker, styles.bill, edit && styles.editBill]}>
                <View><Text style={styles.heading}>{activity.currency}</Text>{!edit && <Text style={styles.caption}>{t("活動幣種")}</Text>}</View>
                <TextInput accessibilityLabel={t("實際帳單總額")} value={editor.finalTotal} onChangeText={(value) => setField("finalTotal", value)}
                  onFocus={onInputFocus} keyboardType="decimal-pad" placeholder={placeholder} placeholderTextColor={colors.muted}
                  style={[styles.billInput, edit && styles.editBillInput]} />
              </View>
              <Text style={styles.caption}>{details ? t("用作核對按明細計算的金額。") : t("填寫已包含服務費及折扣的實付金額。")}</Text>
              <ErrorText message={fieldError("finalTotal") ?? fieldError("currency")} />
            </Card>

            <Card title={t("分帳方式")} plain={isEditing}>
              <SplitModeSelector mode={editor.mode} onSelect={(mode) => setField("mode", mode)} />
              <Text style={styles.caption}>{t("單筆費用僅使用一種分帳方式。")}</Text>
            </Card>

            {edit && <Text accessibilityRole="header" style={styles.heading}>{formatUiCount(t, participants.length, "participants")}</Text>}
            <Card title={edit ? undefined : t("參與成員")} onLayout={offset("members")}>
              {editor.members.map((member, index) => (
                <View key={member.id} style={index > 0 && styles.divider}>
                  <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: member.included }}
                    accessibilityLabel={t("{0}參與分攤", member.displayName)}
                    onPress={() => setMember(member, { included: !member.included })} style={styles.memberRow}>
                    <View style={[styles.checkbox, member.included && styles.checkedBox]}>
                      {member.included && <Icon name="check" size={14} color={colors.onPrimary} />}
                    </View>
                    <Text style={[styles.label, styles.fill]}>{member.displayName}</Text>
                    <Text style={styles.caption}>{edit && member.included && split
                      ? money(shares.get(member.id) ?? 0) : member.included ? t("參與分攤") : t("不參與")}</Text>
                  </Pressable>
                  {editor.mode === "individual" && !editor.itemized && member.included && (
                    <AmountField label={t("{0}的個人消費", member.displayName)} value={member.personalAmount}
                      onChange={(personalAmount) => setMember(member, { personalAmount })} placeholder={placeholder}
                      error={fieldError("personalAmount", member.id)} onFocus={onInputFocus} />
                  )}
                </View>
              ))}
              <ErrorText message={fieldError("members")} />
              {editor.mode === "treat" && (
                <View style={styles.subsection}>
                  <Text style={styles.label}>{t("誰請客？")}</Text>
                  <View accessibilityRole="radiogroup" style={styles.options}>
                    {participants.map(({ id, displayName }) => (
                      <Option key={id} label={displayName} selected={editor.hostId === id} onPress={() => setField("hostId", id)} />
                    ))}
                  </View>
                  <ErrorText message={fieldError("hostId")} />
                  <Text style={styles.label}>{t("請客者最終承擔")}</Text>
                  <View accessibilityRole="radiogroup" style={styles.options}>
                    <Option label={t("固定金額")} selected={editor.coverKind === "fixed"} onPress={() => setField("coverKind", "fixed")} />
                    <Option label={t("總額百分比")} selected={editor.coverKind === "percentage"} onPress={() => setField("coverKind", "percentage")} />
                  </View>
                  {editor.coverKind === "fixed" ? amountField("coverAmount", t("固定金額")) : amountField("coverPercentage", t("總額百分比（%）"))}
                  <View style={styles.memberRow}>
                    <Text style={[styles.label, styles.fill]}>{t("請客者也分攤餘額")}</Text>
                    <Switch accessibilityLabel={t("請客者也分攤餘額")} value={editor.includeHostInRemainder}
                      trackColor={{ true: colors.ink }} onValueChange={(value) => setField("includeHostInRemainder", value)} />
                  </View>
                </View>
              )}
              {editor.mode === "individual" && !editor.itemized && (
                <View style={styles.subsection}>
                  {amountField("sharedAmount", t("公共消費總額"))}
                  <Text style={styles.label}>{t("公共消費參與者")}</Text>
                  <View style={styles.options}>
                    {participants.map((member) => <Option key={member.id} label={member.displayName} selected={member.shareCommon}
                      multiple onPress={() => setMember(member, { shareCommon: !member.shareCommon })} />)}
                  </View>
                  <ErrorText message={fieldError("sharedMembers")} />
                </View>
              )}
              <AdvancedMethodFields editor={editor} participants={participants} update={updateEditor}
                error={fieldError} onFocus={onInputFocus} />
            </Card>

            <Card title={`${paymentCopy.heading} *`} onLayout={offset("payer")}>
              {rows !== undefined && payment ? <>
                {rows.map((row, index) => {
                  const selected = editor.members.find(({ id }) => id === row.memberId);
                  const rowError = payment.rowErrors[index];
                  return <View key={index} style={styles.subsection}>
                    <Text style={styles.label}>{paymentCopy.payer} {index + 1}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={`${paymentCopy.payer} ${index + 1} · ${selected?.displayName ?? paymentCopy.choose}`}
                      accessibilityState={{ expanded: openPaymentRow === index }}
                      onPress={() => setOpenPaymentRow(openPaymentRow === index ? undefined : index)}
                      style={({ pressed }) => [styles.picker, pressed && styles.dimmed]}>
                      <Text style={[styles.label, styles.fill]}>{selected?.displayName ?? paymentCopy.choose}</Text>
                      <Icon name="down" size={17} />
                    </Pressable>
                    {openPaymentRow === index && <View accessibilityRole="radiogroup" style={styles.options}>
                      {editor.members.filter(({ id }) => !rows.some((other, at) => at !== index && other.memberId === id))
                        .map(({ id, displayName }) => <Option key={id} label={displayName} selected={row.memberId === id}
                          onPress={() => { editPaymentRow(index, { memberId: id }); setOpenPaymentRow(undefined); }} />)}
                    </View>}
                    <AmountField label={paymentCopy.paid} value={row.amount} placeholder={placeholder} onFocus={onInputFocus}
                      onChange={(amount) => editPaymentRow(index, { amount })}
                      error={rowError && (row.memberId || row.amount.trim() || attempted) ? merchantPaymentError(rowError, paymentCopy) : undefined} />
                    {rows.length > 2 && <Pressable accessibilityRole="button" style={({ pressed }) => [styles.memberRow, pressed && styles.dimmed]}
                      onPress={() => { setOpenPaymentRow(undefined); setField("paymentRows", rows.filter((_, at) => at !== index)); }}>
                      <Text style={styles.label}>{paymentCopy.remove} {index + 1}</Text>
                    </Pressable>}
                  </View>;
                })}
                {rows.length < editor.members.length && <Pressable accessibilityRole="button" style={({ pressed }) => [styles.memberRow, pressed && styles.dimmed]}
                  onPress={() => setField("paymentRows", [...rows, { memberId: "", amount: "" }])}>
                  <Icon name="plus" size={17} /><Text style={styles.label}>{paymentCopy.add}</Text>
                </Pressable>}
                <View style={styles.previewRow}>
                  <Text style={[styles.caption, styles.fill]}>{paymentCopy.paidTotal}</Text>
                  <Text style={styles.amount}>{money(payment.paidMinor)}</Text>
                </View>
                {remaining !== undefined && <View style={styles.previewRow}>
                  <Text style={[styles.caption, styles.fill]}>{remaining < 0n ? paymentCopy.excess : paymentCopy.remaining}</Text>
                  <Text style={styles.amount}>{money(remaining < 0n ? -remaining : remaining)}</Text>
                </View>}
                <ErrorText message={pro.status !== "pro" ? paymentCopy.proRequired
                  : billTotal === undefined ? paymentCopy.billRequired
                  : remaining !== undefined && remaining !== 0n ? paymentCopy.mismatch
                  : payment.result.ok || payment.result.error.field !== "merchantPayment" ? undefined : merchantPaymentError(payment.result.error.code, paymentCopy)} />
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.memberRow, pressed && styles.dimmed]} onPress={() => {
                  setOpenPaymentRow(undefined);
                  updateEditor({ merchantPayerId: editor.merchantPayerId ?? (rows[0]?.memberId || undefined), paymentRows: undefined });
                }}><Text style={styles.label}>{paymentCopy.single}</Text></Pressable>
              </> : <>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showPayers }} onPress={() => setShowPayers(!showPayers)} style={styles.picker}>
                <View style={[styles.fill, styles.field]}>
                  <Text style={styles.label}>{payer?.displayName ?? paymentCopy.choose}</Text>
                  {payer && total && <Text style={styles.caption}>{paymentCopy.paid} {total}</Text>}
                </View>
                <Icon name={showPayers ? "minus" : "down"} size={17} />
              </Pressable>
              {showPayers && (
                <View accessibilityRole="radiogroup" style={styles.options}>
                  {editor.members.map(({ id, displayName }) => <Option key={id} label={displayName} selected={editor.merchantPayerId === id}
                    onPress={() => { setField("merchantPayerId", id); setShowPayers(false); }} />)}
                </View>
              )}
              <ErrorText message={attempted && !payer ? paymentCopy.required : undefined} />
              {editor.members.length > 1 && <Pressable accessibilityRole="button"
                style={({ pressed }) => [styles.memberRow, pressed && styles.dimmed]} onPress={startMultiple}>
                <Icon name="plus" size={17} /><Text style={styles.label}>{paymentCopy.multiple}{pro.status === "pro" ? "" : " · Pro"}</Text>
              </Pressable>}
              {originalIsMultiple && pro.status !== "pro" && <ErrorText message={paymentCopy.proRequired} />}
              </>}
              <Text style={styles.caption}>{paymentCopy.separate}</Text>
            </Card>

            {edit && <Card onLayout={offset("date")}>{dateField}</Card>}

            <Card onLayout={offset("details")}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showDetails }}
                onPress={() => setShowDetails(!showDetails)} style={styles.memberRow}>
                <Text style={[styles.heading, styles.fill]}>{t("費用明細（選填）")}</Text>
                <Icon name={showDetails ? "minus" : "down"} size={17} />
              </Pressable>
              <Text style={styles.caption}>{details ? t("已啟用費用明細，實付金額只用來核對。") : t("需要服務費或整單折扣時再展開，避免重複加費。")}</Text>
              {showDetails && (
                <>
                  <View style={styles.memberRow}>
                    <Text style={[styles.label, styles.fill]}>{t("按費用明細計算")}</Text>
                    <Switch accessibilityLabel={t("按費用明細計算")} value={details} trackColor={{ true: colors.ink }}
                      onValueChange={(value) => setField("chargeMode", value ? "details" : "finalTotal")} />
                  </View>
                  {details && (
                    <>
                      {amountField("subtotal", t("商品小計"))}
                      {amountField("discount", t("固定折扣（選填）"))}
                      <Text style={styles.label}>{t("服務費")}</Text>
                      <View accessibilityRole="radiogroup" style={styles.options}>
                        <Option label={t("無")} selected={editor.serviceFeeMode === "none"} onPress={() => setField("serviceFeeMode", "none")} />
                        <Option label={t("實際金額")} selected={editor.serviceFeeMode === "manual"} onPress={() => setField("serviceFeeMode", "manual")} />
                        <Option label={t("快捷 10%")} selected={editor.serviceFeeMode === "quick10"} onPress={() => setField("serviceFeeMode", "quick10")} />
                      </View>
                      {editor.serviceFeeMode === "manual" && amountField("serviceFee", t("實際服務費"))}
                      {editor.serviceFeeMode === "quick10" && (
                        <View accessibilityRole="radiogroup" style={styles.options}>
                          <Option label={t("折扣前小計")} selected={editor.serviceFeeBasis === "beforeDiscount"} onPress={() => setField("serviceFeeBasis", "beforeDiscount")} />
                          <Option label={t("折扣後小計")} selected={editor.serviceFeeBasis === "afterDiscount"} onPress={() => setField("serviceFeeBasis", "afterDiscount")} />
                        </View>
                      )}
                      {editor.serviceFeeMode !== "manual" && <ErrorText message={fieldError("serviceFee")} />}
                      <AdvancedChargeFields editor={editor} participants={participants} update={updateEditor} error={fieldError} />
                    </>
                  )}
                </>
              )}
            </Card>

            <Card title={t("分攤預覽")}>
              {split ? (
                <>
                  <View style={styles.previewRow}>
                    <Text style={[styles.caption, styles.fill]}>{t("實際帳單總額")}</Text><Text style={styles.amount}>{total}</Text>
                  </View>
                  <View style={styles.previewShares}>
                    {editor.members.map(({ id, displayName }, index) => (
                      <View key={id} style={[styles.previewRow, index > 0 && styles.divider]}>
                        <Text style={[styles.label, styles.fill]}>{displayName}{" " + t("· 應承擔")}</Text>
                        <Text style={styles.amount}>{money(shares.get(id) ?? 0)}</Text>
                      </View>
                    ))}
                  </View>
                  <View style={[styles.previewRow, styles.divider]}>
                    <Text style={[styles.label, styles.fill]}>{t("分攤合計")}</Text><Text style={styles.amount}>{total}</Text>
                  </View>
                  <Text style={styles.caption}>{t("分攤合計與實付總額一致。")}</Text>
                </>
              ) : <Text style={styles.caption}>{t("填妥金額及分攤資料後，即可查看每位成員的承擔額。")}</Text>}
            </Card>
            {!edit && <Card>
              <Text style={styles.label}>{t("儲存至活動「{0}」", activity.name)}</Text>
              <Text style={styles.caption}>{t("儲存後會更新活動帳本及結算建議。")}</Text>
            </Card>}
          </>
        )}
      </ScrollView>
      {showTemplates && activity && <ExpenseTemplatesSheet onBack={() => setShowTemplates(false)} onSelect={(template) => {
        const fields = templateFields(template, activity.currency);
        setName(fields.name);
        if (fields.amount !== undefined) updateEditor({ finalTotal: fields.amount, chargeMode: "finalTotal" });
        markDirty();
        setShowTemplates(false);
      }} />}
      <View style={styles.footer}>
        <View style={styles.footerContent}>
          <ErrorText message={saveError} />
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !formReady || saving || multiBlocked, busy: saving }}
            disabled={!formReady || saving || multiBlocked} onPress={() => { void save(); }}
            style={({ pressed }) => [styles.saveButton, (pressed || !formReady || saving || multiBlocked) && styles.dimmed]}>
            <Text style={styles.saveText}>{edit ? (saving ? t("正在計算…") : t("預覽更正影響")) : (saving ? t("正在儲存…") : t("儲存"))}</Text>
          </Pressable>
          {!edit && <Pressable accessibilityRole="button" disabled={!formReady || saving || multiBlocked}
            onPress={() => void save(true)} style={[styles.saveButton, { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
              (!formReady || saving || multiBlocked) && styles.dimmed]}>
            <Text style={[styles.saveText, { color: colors.ink }]}>{t("儲存並新增下一筆")}</Text>
          </Pressable>}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.page },
  hidden: { display: "none" },
  notice: { backgroundColor: colors.quiet, borderRadius: 12, padding: 12, gap: 5 },
  header: {
    width: "100%", maxWidth: 620, alignSelf: "center", minHeight: 52, paddingHorizontal: 18,
    flexDirection: "row", alignItems: "center", gap: 8,
  },
  headerSide: { flex: 1, minHeight: 44, justifyContent: "center", alignItems: "flex-start" },
  headerRight: { alignItems: "flex-end" },
  title: { color: colors.ink, fontWeight: "700", fontSize: 19, textAlign: "center", flexShrink: 1 },
  cancel: { color: colors.muted, fontSize: 15, fontWeight: "600" },
  scroll: { flex: 1 },
  content: { width: "100%", maxWidth: 620, alignSelf: "center", paddingHorizontal: 18, paddingTop: 8, paddingBottom: 16, gap: 12 },
  context: { flexDirection: "row", alignItems: "center", gap: 8 },
  badge: { backgroundColor: colors.tile, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5 },
  card: { padding: 15, gap: 9, backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1, borderRadius: 16 },
  heading: { color: colors.ink, fontSize: 17, fontWeight: "700" },
  label: { color: colors.ink, fontSize: 15, fontWeight: "600" },
  caption: { color: colors.muted, fontSize: 13, flexShrink: 1 },
  field: { gap: 5 },
  input: {
    minHeight: 46, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, color: colors.ink,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: 11,
  },
  inputText: { color: colors.ink, fontSize: 16 },
  picker: {
    minHeight: 46, paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center",
    gap: 8, borderWidth: 1, borderColor: colors.line, borderRadius: 11,
  },
  bill: { minHeight: 62 },
  editBill: { minHeight: 48, backgroundColor: colors.surface },
  billInput: { flex: 1, minHeight: 44, color: colors.ink, fontSize: 28, fontWeight: "700", fontVariant: ["tabular-nums"], textAlign: "right" },
  editBillInput: { minHeight: 30, fontSize: 19 },
  fill: { flex: 1 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  memberRow: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 9 },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderColor: colors.muted, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  checkedBox: { backgroundColor: colors.primary, borderColor: colors.primary },
  subsection: { gap: 8, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  option: {
    maxWidth: "100%", minHeight: 44, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: colors.line,
    borderRadius: 10, flexDirection: "row", alignItems: "center", gap: 5,
  },
  selectedOption: { backgroundColor: colors.quiet, borderColor: colors.muted },
  optionText: { color: colors.ink, fontSize: 14, flexShrink: 1 },
  previewShares: { backgroundColor: colors.quiet, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, borderRadius: 11, paddingHorizontal: 12 },
  previewRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 7 },
  amount: { color: colors.ink, fontSize: 15, fontWeight: "700", textAlign: "right", fontVariant: ["tabular-nums"], marginLeft: "auto" },
  error: { color: "#9A372B", fontSize: 14 },
  footer: { paddingHorizontal: 18, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  footerContent: { width: "100%", maxWidth: 584, alignSelf: "center", gap: 6 },
  saveButton: {
    minHeight: 52, padding: 10, backgroundColor: colors.primary, borderRadius: 13, justifyContent: "center", alignItems: "center",
  },
  saveText: { color: colors.onPrimary, fontSize: 17, fontWeight: "700" },
  dimmed: { opacity: 0.65 },
});
