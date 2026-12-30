import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { clearDraft, loadDraft, saveDraft } from '../../core/drafts';
import { localRef, type PickPhoto, type StoredPhoto, validatePhoto } from '../../core/photos';
import { type Issue, validateReading } from '../../core/validation';
import { t } from '../../i18n';
import { useServices } from '../AppContext';
import { Button } from '../components/Button';
import { qualified, T } from '../testIDs';
import { colors, s } from '../theme';

export function ReadingScreen({ orderId, onDone, pickPhoto }: { orderId: string; onDone: () => void; pickPhoto?: PickPhoto }) {
  const svc = useServices();
  const order = svc.orders.get(orderId)!;
  const [raw, setRaw] = useState('');
  const [confirmed, setConfirmed] = useState<Set<Issue['code']>>(new Set());
  const [reason, setReason] = useState('');
  const [photo, setPhoto] = useState<StoredPhoto | undefined>();
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [camera, setCamera] = useState<'ok' | 'denied' | 'blocked'>('ok');
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const restored = useRef(false);

  // restore a draft once (app was killed mid-entry), then autosave every change
  useEffect(() => {
    void loadDraft(svc.kv, orderId, svc.clock.now()).then((d) => {
      if (d) {
        setRaw(d.raw);
        setConfirmed(new Set(d.confirmed as Issue['code'][]));
        setReason(d.reason);
        setPhoto(d.photo);
      }
      restored.current = true;
    });
  }, [svc, orderId]);
  useEffect(() => {
    if (restored.current && !saved) {
      void saveDraft(svc.kv, { orderId, raw, confirmed: [...confirmed], reason, photo, savedAt: svc.clock.now() });
    }
  }, [svc, orderId, raw, confirmed, reason, photo, saved]);

  const result = useMemo(() => validateReading(raw, order.meter, new Date(svc.clock.now()), confirmed), [raw, order.meter, confirmed, svc.clock]);
  const warnings = result.issues.filter((i) => i.kind === 'warning');
  const needsReason = warnings.length > 0;
  const canSave = result.canSubmit && (!needsReason || reason.trim().length >= 5);

  function toggle(code: Issue['code']) {
    const next = new Set(confirmed);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    setConfirmed(next);
  }

  async function takePhoto() {
    if (!pickPhoto || !svc.photos) return;
    setPhotoError(null);
    const r = await pickPhoto();
    if (r.status === 'denied') return setCamera(r.canAskAgain ? 'denied' : 'blocked');
    setCamera('ok');
    if (r.status === 'cancelled') return; // keep the previous photo, if any
    const stored = await svc.photos.persist(r.uri);
    const problem = validatePhoto(stored);
    if (problem) {
      await svc.photos.remove(stored.uri);
      return setPhotoError(problem);
    }
    if (photo) await svc.photos.remove(photo.uri); // replaced by a retake
    setPhoto(stored);
  }

  async function removePhoto() {
    if (photo && svc.photos) await svc.photos.remove(photo.uri);
    setPhoto(undefined);
  }

  /** Saving is the one step that must never fail silently: say so and keep everything on screen (and in the draft). */
  async function submit() {
    setSaveError(false);
    try {
      await save();
    } catch {
      setSaveError(true);
    }
  }

  async function save() {
    // the photo goes first: the outbox uploads it, then rewrites the reading's local reference to the server id
    const photoOp = photo ? await svc.outbox.enqueue('photo', orderId, { ...photo }) : null;
    await svc.outbox.enqueue('reading', orderId, {
      work_order_id: orderId,
      value: result.value,
      read_at: new Date(svc.clock.now()).toISOString(),
      photo_id: photoOp ? localRef(photoOp.op_id) : null,
      override_reason: needsReason ? reason.trim() : null,
    });
    await clearDraft(svc.kv, orderId);
    setSaved(true);
    void svc.sync.kick();
    onDone();
  }

  return (
    <ScrollView testID={T.reading.screen} style={s.screen} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>{t('reading.title')}</Text>
      <Text style={s.label}>
        {order.meter.serial} · {order.meter.digits} dials · {order.meter.decimals} dp · last {order.meter.last_reading}
      </Text>
      <TextInput
        testID={T.reading.input}
        accessibilityLabel={t('reading.input')}
        style={[s.input, { fontSize: 28, letterSpacing: 2 }]}
        keyboardType="decimal-pad"
        value={raw}
        onChangeText={(v) => {
          setRaw(v);
          setConfirmed(new Set()); // a changed number invalidates previous confirmations
        }}
        autoFocus
      />
      {result.consumption !== null && result.issues.every((i) => i.kind === 'warning') ? (
        <Text testID={T.reading.consumption} style={s.body}>
          {t('reading.consumption', { n: result.consumption })}
        </Text>
      ) : null}

      {raw
        ? result.issues.map((i) => (
            <View key={i.code} testID={qualified(T.reading.issue, i.code)} style={{ marginVertical: 6 }}>
              <Text style={i.kind === 'error' ? s.error : s.warn} accessibilityLiveRegion="polite">
                {i.message}
              </Text>
              {i.kind === 'warning' ? (
                <Pressable
                  testID={qualified(T.reading.confirm, i.code)}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: confirmed.has(i.code) }}
                  accessibilityLabel={t('reading.confirm')}
                  onPress={() => toggle(i.code)}
                  style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
                >
                  <Switch value={confirmed.has(i.code)} onValueChange={() => toggle(i.code)} importantForAccessibility="no" />
                  <Text style={[s.body, { marginLeft: 8, flex: 1 }]}>{t('reading.confirm')}</Text>
                </Pressable>
              ) : null}
            </View>
          ))
        : null}

      {needsReason ? (
        <TextInput
          testID={T.reading.reason}
          accessibilityLabel={t('reading.reason')}
          placeholder={t('reading.reason')}
          style={s.input}
          value={reason}
          onChangeText={setReason}
        />
      ) : null}

      {pickPhoto && svc.photos ? (
        <View style={{ marginVertical: 8 }}>
          {photo ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Image
                testID={T.reading.photoPreview}
                source={{ uri: photo.uri }}
                style={{ width: 72, height: 72, borderRadius: 6 }}
                accessibilityLabel={t('reading.photoAttached', { size: `${Math.max(1, Math.round(photo.bytes / 1024))} KB` })}
              />
              <Button testID={T.reading.photoRemove} tone="quiet" label={t('reading.photoRemove')} onPress={removePhoto} />
            </View>
          ) : null}
          <Button testID={T.reading.photo} tone="quiet" label={photo ? t('reading.photoRetake') : t('reading.photo')} onPress={takePhoto} />
          {photoError ? (
            <Text testID={T.reading.photoError} style={s.error} accessibilityLiveRegion="polite">
              {photoError}
            </Text>
          ) : null}
          {camera !== 'ok' ? (
            <View testID={T.reading.cameraDenied}>
              <Text style={s.warn}>{t(camera === 'blocked' ? 'reading.cameraBlocked' : 'reading.cameraDenied')}</Text>
              {camera === 'blocked' ? (
                <Button testID={T.reading.openSettings} tone="quiet" label={t('reading.openSettings')} onPress={() => void Linking.openSettings()} />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {saveError ? (
        <Text testID={T.reading.saveError} style={s.error} accessibilityLiveRegion="assertive">
          {t('reading.saveError')}
        </Text>
      ) : null}
      <Button testID={T.reading.submit} label={t('reading.submit')} disabled={!canSave} onPress={submit} />
      {saved ? (
        <Text testID={T.reading.saved} style={{ color: colors.ok }}>
          {t('reading.saved')}
        </Text>
      ) : null}
    </ScrollView>
  );
}
