import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { t } from '../../i18n';
import { useLiveData } from '../AppContext';
import { Button } from '../components/Button';
import { qualified, T } from '../testIDs';
import { colors, s } from '../theme';

export function SyncScreen() {
  const svc = useLiveData();
  const [busy, setBusy] = useState(false);
  const stats = svc.outbox.stats();
  const dead = svc.outbox.list().filter((o) => o.state === 'dead');

  async function syncNow() {
    setBusy(true);
    try {
      await svc.sync.kick();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView testID={T.sync.screen} style={s.screen}>
      <Text style={s.h1}>{t('sync.title')}</Text>
      <Text testID={T.sync.pending} style={s.body}>
        {t('sync.pending', { n: stats.pending })}
      </Text>
      <Text testID={T.sync.dead} style={[s.body, stats.dead ? { color: colors.danger } : null]}>
        {t('sync.dead', { n: stats.dead })}
      </Text>
      {stats.breaker !== 'closed' ? (
        <Text testID={T.sync.breaker} style={s.warn}>
          {t('sync.breaker')}
        </Text>
      ) : null}
      {svc.sync.last ? (
        <Text testID={T.sync.lastResult} style={s.label}>
          {`sent ${svc.sync.last.sent} · applied ${svc.sync.last.applied} · retrying ${svc.sync.last.retrying}${svc.sync.last.skippedReason ? ' · ' + svc.sync.last.skippedReason : ''}`}
        </Text>
      ) : null}
      <Button testID={T.sync.syncNow} label={t('sync.now')} busy={busy} disabled={!svc.net.isOnline() || !stats.pending} onPress={syncNow} />
      {dead.map((op) => (
        <View key={op.op_id} testID={qualified(T.sync.deadRow, op.workOrderId)} style={s.card}>
          <Text style={s.body}>
            {op.kind} · {op.workOrderId}
          </Text>
          <Text style={s.error}>{op.lastError}</Text>
          <Button testID={qualified(T.sync.retry, op.workOrderId)} tone="quiet" label={t('sync.retry')} onPress={() => svc.outbox.retry(op.op_id)} />
          <Button testID={qualified(T.sync.discard, op.workOrderId)} tone="danger" label={t('sync.discard')} onPress={() => svc.outbox.discard(op.op_id)} />
        </View>
      ))}
    </ScrollView>
  );
}
