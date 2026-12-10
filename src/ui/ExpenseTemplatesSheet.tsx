import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getLocalDatabase } from "../data/database.ts";
import { createExpenseTemplateRepository, type ExpenseTemplate } from "../data/expenseTemplates.ts";
import { formatResultMoney } from "../services/quickSplitResult.ts";
import { ConversionButton, ConversionPage } from "./QuickSplitConversionScreen.tsx";
import { useCopy } from "./useCopy.ts";
import { colors, Icon } from "./visuals.tsx";

async function repository() {
  return createExpenseTemplateRepository(await getLocalDatabase());
}

export function ExpenseTemplatesEntry({ onPress, manage = false, disabled = false }: {
  onPress: () => void; manage?: boolean; disabled?: boolean;
}) {
  const t = useCopy();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    accessibilityHint={manage ? t("查看及管理已儲存的模板") : t("選擇已儲存的費用模板")}
    onPress={onPress} style={({ pressed }) => [styles.entry, pressed && styles.entryPressed, disabled && styles.entryDisabled]}>
    <Icon name="bookmark" size={20} />
    <Text style={styles.entryTitle}>{t("常用費用模板")}</Text>
    <Icon name="next" size={16} color={colors.muted} />
  </Pressable>;
}

export function ExpenseTemplatesSheet({ onBack, onSelect }: {
  onBack: () => void; onSelect?: (template: ExpenseTemplate) => void;
}) {
  const t = useCopy();
  const [rows, setRows] = useState<ExpenseTemplate[]>();
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const reload = useCallback(async () => {
    setRows(await (await repository()).list());
  }, []);
  // Both entry points mount a fresh sheet, so each opening reads committed templates.
  useEffect(() => {
    let active = true;
    void repository().then((repo) => repo.list()).then(
      (templates) => { if (active) setRows(templates); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, []);

  async function perform(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      await action();
      setEditing(undefined);
      await reload();
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const close = () => { if (!pending.current) onBack(); };
  return <Modal animationType="slide" onRequestClose={close}>
    <SafeAreaView style={styles.screen}>
      <ConversionPage title={t("常用費用模板")} onBack={close} busy={busy}>
        {error && <>
          <Text accessibilityRole="alert" style={styles.text}>{t("未能操作模板，請檢查名稱或重試。")}</Text>
          {!rows && <ConversionButton label={t("重新讀取")} onPress={() => void perform(async () => {})} />}
        </>}
        {!rows && !error && <ActivityIndicator color={colors.ink} />}
        {rows?.length === 0 && <Text style={styles.text}>{t("尚未有模板。可從費用詳情建立模板。")}</Text>}
        {rows?.map((row) => <View key={row.id} style={styles.card}>
          {editing === row.id ? <>
            <TextInput accessibilityLabel={t("重新命名模板")} value={name} onChangeText={setName}
              maxLength={160} autoFocus style={styles.input} />
            <ConversionButton label={t("儲存")} disabled={!name.trim() || busy}
              onPress={() => void perform(async () => (await repository()).rename(row.id, name))} />
            <Pressable accessibilityRole="button" style={styles.action} onPress={() => setEditing(undefined)}>
              <Text style={styles.text}>{t("取消")}</Text>
            </Pressable>
          </> : <>
            {onSelect ? <Pressable accessibilityRole="button" accessibilityLabel={`${t("使用模板")} ${row.name}`}
              style={styles.action} onPress={() => onSelect(row)}>
              <TemplateSummary row={row} />
            </Pressable> : <View style={styles.action}><TemplateSummary row={row} /></View>}
            <View style={styles.actions}>
              <Pressable accessibilityRole="button" style={styles.action} onPress={() => { setName(row.name); setEditing(row.id); }}>
                <Text style={styles.text}>{t("重新命名模板")}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.action} onPress={() => Alert.alert(
                t("刪除模板？"), t("只會刪除模板，已記錄的費用會保留。"), [
                  { text: t("取消"), style: "cancel" },
                  { text: t("刪除"), style: "destructive", onPress: () => void perform(async () => (await repository()).remove(row.id)) },
                ])}>
                <Text style={styles.text}>{t("刪除")}</Text>
              </Pressable>
            </View>
          </>}
        </View>)}
      </ConversionPage>
    </SafeAreaView>
  </Modal>;
}

function TemplateSummary({ row }: { row: ExpenseTemplate }) {
  return <>
    <Text style={styles.title}>{row.name}</Text>
    {row.amount && <Text style={styles.text}>{formatResultMoney(row.amount.currency, row.amount.amountMinor)}</Text>}
  </>;
}

const styles = StyleSheet.create({
  entry: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52,
    paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: colors.line,
    borderRadius: 12, backgroundColor: colors.surface },
  entryTitle: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: "600" },
  entryPressed: { backgroundColor: colors.quiet },
  entryDisabled: { opacity: 0.55 },
  screen: { flex: 1, backgroundColor: colors.page },
  card: { borderColor: colors.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: colors.surface },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  action: { minHeight: 44, justifyContent: "center" },
  title: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  text: { color: colors.ink, fontSize: 15 },
  input: { color: colors.ink, minHeight: 46, fontSize: 16 },
});
