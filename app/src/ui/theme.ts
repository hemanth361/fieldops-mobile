import { StyleSheet } from 'react-native';

export const colors = {
  bg: '#F6F7F9',
  card: '#FFFFFF',
  ink: '#111418',
  muted: '#5B6470',
  primary: '#0B5FFF',
  danger: '#C62828',
  warn: '#B26A00',
  ok: '#1B7F3B',
  line: '#E3E6EA',
};

// touch targets >= 48dp (field gloves, Material guidance); text scales with system font size
export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: 16 },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: colors.line },
  h1: { fontSize: 24, fontWeight: '700', color: colors.ink, marginBottom: 12 },
  label: { fontSize: 14, color: colors.muted, marginBottom: 4 },
  body: { fontSize: 16, color: colors.ink },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.line, borderRadius: 8, paddingHorizontal: 12, fontSize: 18, backgroundColor: '#fff', marginBottom: 12 },
  button: { minHeight: 48, borderRadius: 8, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, marginVertical: 6 },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  banner: { padding: 12, borderRadius: 8, marginBottom: 12 },
  error: { color: colors.danger, fontSize: 15, marginBottom: 8 },
  warn: { color: colors.warn, fontSize: 15, marginBottom: 8 },
});
