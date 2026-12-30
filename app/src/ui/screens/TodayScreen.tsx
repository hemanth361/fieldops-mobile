import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import type { WorkOrder } from '../../core/types';
import { t } from '../../i18n';
import { useLiveData } from '../AppContext';
import { Button } from '../components/Button';
import { qualified, T } from '../testIDs';
import { colors, s } from '../theme';

const PRIORITY_ORDER = { emergency: 0, high: 1, normal: 2, low: 3 } as const;

export function TodayScreen({ onOpen, onSync, onLogout }: { onOpen: (id: string) => void; onSync: () => void; onLogout: () => void }) {
  const svc = useLiveData();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = svc.net.isOnline();
  const { pending, dead } = svc.outbox.stats();

  const load = useCallback(async () => {
    if (!svc.net.isOnline()) return; // cached list stays on screen
    setLoading(true);
    setError(null);
    try {
      await svc.orders.refresh(svc.clock.now());
    } catch {
      setError(t('today.error'));
    } finally {
      setLoading(false);
    }
  }, [svc]);

  useEffect(() => {
    void load();
  }, [load]);

  const data = [...svc.orders.list()].sort(
    (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.scheduled_for.localeCompare(b.scheduled_for),
  );

  return (
    <View testID={T.today.screen} style={s.screen}>
      {!online ? (
        <Text testID={T.today.offlineBanner} style={[s.banner, { backgroundColor: '#FFF4E0', color: colors.warn }]} accessibilityLiveRegion="polite">
          {t('today.offline')}
        </Text>
      ) : null}
      {dead > 0 ? (
        // rejected work is not "pending": without this the technician would never learn a reading was refused
        <Pressable testID={T.today.deadBadge} onPress={onSync} accessibilityRole="button" accessibilityLabel={t('today.dead', { n: dead })}>
          <Text style={[s.banner, { backgroundColor: '#FDECEA', color: colors.danger }]}>{t('today.dead', { n: dead })}</Text>
        </Pressable>
      ) : null}
      {pending > 0 ? (
        <Pressable testID={T.today.syncBadge} onPress={onSync} accessibilityRole="button" accessibilityLabel={t('today.pending', { n: pending })}>
          <Text style={[s.banner, { backgroundColor: '#E8F0FF', color: colors.primary }]}>{t('today.pending', { n: pending })}</Text>
        </Pressable>
      ) : null}
      {error && !data.length ? (
        <View>
          <Text testID={T.today.error} style={s.error}>
            {error}
          </Text>
          <Button testID={T.today.retry} label={t('today.retry')} onPress={load} />
        </View>
      ) : null}
      <FlatList
        testID={T.today.list}
        data={data}
        keyExtractor={(o) => o.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
        ListEmptyComponent={
          !loading && !error ? (
            <Text testID={T.today.empty} style={s.body}>
              {t('today.empty')}
            </Text>
          ) : null
        }
        renderItem={({ item }) => <Row order={item} onPress={() => onOpen(item.id)} />}
      />
      <Button testID={T.today.logout} label={t('today.logout')} tone="quiet" onPress={onLogout} />
    </View>
  );
}

function Row({ order, onPress }: { order: WorkOrder; onPress: () => void }) {
  const urgent = order.priority === 'emergency' || order.priority === 'high';
  return (
    <Pressable
      testID={qualified(T.today.row, order.id)}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${order.type} at ${order.address}, ${order.status.replace(/_/g, ' ')}${urgent ? ', ' + order.priority : ''}`}
      style={[s.card, urgent ? { borderLeftWidth: 4, borderLeftColor: colors.danger } : null]}
    >
      <Text style={s.body}>{order.address}</Text>
      <Text style={s.label}>
        {order.type} · {order.status.replace(/_/g, ' ')} · {order.meter.serial}
      </Text>
    </Pressable>
  );
}
