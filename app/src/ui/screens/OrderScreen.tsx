import React, { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput } from 'react-native';
import { canTransition } from '../../core/conflict';
import type { OrderStatus } from '../../core/types';
import { t, type Key } from '../../i18n';
import { useLiveData } from '../AppContext';
import { Button } from '../components/Button';
import { qualified, T } from '../testIDs';
import { colors, s } from '../theme';

const NEXT: OrderStatus[] = ['en_route', 'on_site', 'completed', 'unable_to_complete'];

export function OrderScreen({ orderId, onRecordReading }: { orderId: string; onRecordReading: () => void }) {
  const svc = useLiveData();
  const order = svc.orders.get(orderId);
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [dispatchNote, setDispatchNote] = useState<string | null>(null);

  useEffect(
    () =>
      svc.outbox.subscribe((e) => {
        if (e.type === 'conflict_merged' && e.op.workOrderId === orderId && e.serverWins.length) {
          setDispatchNote(t('order.dispatchUpdated', { fields: e.serverWins.join(', ') }));
        }
      }),
    [svc, orderId],
  );

  if (!order) {
    return (
      <Text testID={T.order.notFound} style={[s.screen, s.error]}>
        {t('order.notFound')}
      </Text>
    );
  }

  async function patch(changes: Record<string, unknown>) {
    const base = svc.orders.serverCopy(orderId)!;
    await svc.outbox.enqueue('order_patch', orderId, { id: orderId, base_version: base.version, changes }, base);
    void svc.sync.kick();
  }

  const canRead = order.status === 'on_site' && (order.type === 'read' || order.type === 'replace');

  return (
    <ScrollView testID={T.order.screen} style={s.screen}>
      {dispatchNote ? (
        <Text testID={T.order.dispatchUpdated} style={[s.banner, { backgroundColor: '#FFF4E0', color: colors.warn }]}>
          {dispatchNote}
        </Text>
      ) : null}
      <Text testID={T.order.address} style={s.h1}>
        {order.address}
      </Text>
      <Text testID={T.order.status} style={s.body}>
        {order.status.replace(/_/g, ' ')}
      </Text>
      <Text testID={T.order.priority} style={s.label}>
        {order.priority}
      </Text>
      <Text testID={T.order.meterSerial} style={s.body}>
        {order.meter.serial} ({order.meter.type})
      </Text>
      <Text testID={T.order.lastReading} style={s.label}>
        {order.meter.last_reading}
      </Text>

      {NEXT.filter((n) => canTransition(order.status, n)).map((n) => (
        <Button
          key={n}
          testID={qualified(T.order.action, n)}
          label={t(`order.action.${n}` as Key)}
          tone={n === 'unable_to_complete' ? 'danger' : 'primary'}
          onPress={() => patch({ status: n })}
        />
      ))}
      {canRead ? <Button testID={T.order.recordReading} label={t('order.record')} onPress={onRecordReading} /> : null}

      <Text style={[s.label, { marginTop: 16 }]}>{t('order.notes')}</Text>
      <TextInput testID={T.order.notes} accessibilityLabel={t('order.notes')} style={[s.input, { minHeight: 96 }]} multiline value={notes} onChangeText={setNotes} />
      <Button testID={T.order.saveNotes} label={t('order.saveNotes')} disabled={notes === order.notes} onPress={() => patch({ notes })} />
    </ScrollView>
  );
}
