/** Small typed i18n. Hindi is shipped because the field workforce in North India often prefers it. */
const en = {
  'login.title': 'FieldOps',
  'login.username': 'Technician ID',
  'login.password': 'Password',
  'login.submit': 'Sign in',
  'login.failed': 'Wrong technician ID or password.',
  'login.offline': 'No connection. Sign-in needs network once per shift.',
  'today.title': "Today's work",
  'today.empty': 'No work orders assigned for today.',
  'today.error': 'Could not load work orders.',
  'today.retry': 'Try again',
  'today.offline': 'Offline. Changes are saved on the phone and will sync automatically.',
  'today.pending': '{n} waiting to sync',
  'today.dead': 'Not accepted: {n}. Tap to review.',
  'today.logout': 'Sign out',
  'order.record': 'Record reading',
  'order.notes': 'Site notes',
  'order.saveNotes': 'Save notes',
  'order.dispatchUpdated': 'Dispatch updated: {fields}',
  'order.notFound': 'This work order is not assigned to you.',
  'order.action.en_route': 'Start driving',
  'order.action.on_site': 'Arrived on site',
  'order.action.completed': 'Complete job',
  'order.action.unable_to_complete': 'Unable to complete',
  'reading.title': 'Meter reading',
  'reading.input': 'Reading',
  'reading.consumption': 'Usage since last read: {n}',
  'reading.confirm': 'I checked the meter, this is correct',
  'reading.reason': 'Reason (required for unusual readings)',
  'reading.photo': 'Add photo of meter',
  'reading.photoRetake': 'Retake photo',
  'reading.photoAttached': 'Photo attached ({size})',
  'reading.photoRemove': 'Remove photo',
  'reading.cameraDenied': 'Camera access is off. You can still save the reading without a photo.',
  'reading.cameraBlocked': 'Camera access is off. Turn it on in Settings to add a photo.',
  'reading.openSettings': 'Open Settings',
  'reading.submit': 'Save reading',
  'reading.saved': 'Saved. It will sync when there is signal.',
  'reading.saveError': 'Not saved. Your reading is still here: try again.',
  'sync.title': 'Sync',
  'sync.pending': 'Waiting: {n}',
  'sync.dead': 'Needs attention: {n}',
  'sync.breaker': 'Server unreachable, pausing retries',
  'sync.now': 'Sync now',
  'sync.discard': 'Discard',
  'sync.retry': 'Try again',
} as const;

export type Key = keyof typeof en;

const hi: Partial<Record<Key, string>> = {
  'login.submit': 'साइन इन करें',
  'today.title': 'आज का काम',
  'today.offline': 'ऑफ़लाइन। बदलाव फ़ोन में सेव हैं और अपने आप सिंक होंगे।',
  'today.pending': '{n} सिंक होने बाकी',
  'order.record': 'रीडिंग दर्ज करें',
  'reading.submit': 'रीडिंग सेव करें',
  'reading.saved': 'सेव हो गया। सिग्नल मिलने पर सिंक होगा।',
  'sync.now': 'अभी सिंक करें',
};

const tables = { en, hi } as const;
export type Locale = keyof typeof tables;
let locale: Locale = 'en';

export const setLocale = (l: Locale) => void (locale = l);
export const missingKeys = (l: Locale) => (Object.keys(en) as Key[]).filter((k) => !(k in tables[l]));

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const s = (tables[locale] as Partial<Record<Key, string>>)[key] ?? en[key];
  return s.replace(/\{(\w+)\}/g, (_, v) => String(vars[v] ?? `{${v}}`));
}
