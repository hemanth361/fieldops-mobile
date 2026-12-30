import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { saveDraft } from '../../core/drafts';
import { missingKeys, setLocale, t } from '../../i18n';
import { LoginScreen } from '../screens/LoginScreen';
import { OrderScreen } from '../screens/OrderScreen';
import { ReadingScreen } from '../screens/ReadingScreen';
import { SyncScreen } from '../screens/SyncScreen';
import { TodayScreen } from '../screens/TodayScreen';
import { T } from '../testIDs';
import { FakeBackend, makeServices, NOW, order, renderWith } from './harness';

const noop = () => {};

describe('LoginScreen', () => {
  it('disables submit until both fields are filled, then signs in', async () => {
    const { services } = await makeServices({ signedIn: false });
    const onSignedIn = jest.fn();
    renderWith(services, <LoginScreen onSignedIn={onSignedIn} />);
    expect(screen.getByTestId(T.login.submit)).toBeDisabled();
    fireEvent.changeText(screen.getByTestId(T.login.username), '  tech.asha ');
    fireEvent.changeText(screen.getByTestId(T.login.password), 'pw');
    fireEvent.press(screen.getByTestId(T.login.submit));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(services.api.tokens.access).toBe('a');
  });

  it('shows a specific message for wrong credentials and for no network', async () => {
    const backend = new FakeBackend();
    const { services } = await makeServices({ signedIn: false, backend });
    renderWith(services, <LoginScreen onSignedIn={noop} />);
    fireEvent.changeText(screen.getByTestId(T.login.username), 'x');
    fireEvent.changeText(screen.getByTestId(T.login.password), 'wrong');
    fireEvent.press(screen.getByTestId(T.login.submit));
    expect(await screen.findByTestId(T.login.error)).toHaveTextContent(t('login.failed'));

    backend.fetch = async () => {
      throw new TypeError('Network request failed');
    };
    (services.api as any).fetchFn = backend.fetch;
    fireEvent.press(screen.getByTestId(T.login.submit));
    await waitFor(() => expect(screen.getByTestId(T.login.error)).toHaveTextContent(t('login.offline')));
  });
});

describe('TodayScreen', () => {
  it('sorts emergencies first and labels rows for screen readers', async () => {
    const backend = new FakeBackend();
    backend.orders = [order({ id: 'wo-1', scheduled_for: '08:00' }), order({ id: 'wo-2', priority: 'emergency', scheduled_for: '15:00', address: '9 Gas St' })];
    const { services } = await makeServices({ backend });
    renderWith(services, <TodayScreen onOpen={noop} onSync={noop} onLogout={noop} />);
    const rows = await screen.findAllByTestId(/^today\.row\./);
    expect(rows.map((r) => r.props.testID)).toEqual(['today.row.wo-2', 'today.row.wo-1']);
    expect(rows[0].props.accessibilityLabel).toBe('read at 9 Gas St, on site, emergency');
  });

  it('empty state', async () => {
    const backend = new FakeBackend();
    backend.orders = [];
    const { services } = await makeServices({ backend });
    renderWith(services, <TodayScreen onOpen={noop} onSync={noop} onLogout={noop} />);
    expect(await screen.findByTestId(T.today.empty)).toBeTruthy();
  });

  it('load error with nothing cached shows retry, and retry recovers', async () => {
    const backend = new FakeBackend();
    backend.failNext = [500];
    const { services } = await makeServices({ backend });
    renderWith(services, <TodayScreen onOpen={noop} onSync={noop} onLogout={noop} />);
    fireEvent.press(await screen.findByTestId(T.today.retry));
    expect(await screen.findByTestId('today.row.wo-1')).toBeTruthy();
  });

  it('offline: shows banner, keeps cached list, does not call the server', async () => {
    const { services, backend, net } = await makeServices();
    await services.orders.refresh(NOW);
    backend.requests = [];
    net.set(false);
    renderWith(services, <TodayScreen onOpen={noop} onSync={noop} onLogout={noop} />);
    expect(screen.getByTestId(T.today.offlineBanner)).toBeTruthy();
    expect(screen.getByTestId('today.row.wo-1')).toBeTruthy();
    expect(backend.requests).toEqual([]);
  });

  it('a rejected reading is visible on Today and leads to the sync screen', async () => {
    const { services } = await makeServices();
    await services.orders.refresh(NOW);
    await services.outbox.enqueue('reading', 'wo-1', { work_order_id: 'wo-1', value: 1 });
    await services.outbox.drain({ sendBatch: async (ops) => ops.map((o) => ({ op_id: o.op_id, status: 422, body: { detail: 'lower than previous' } })) });
    const onSync = jest.fn();
    renderWith(services, <TodayScreen onOpen={noop} onSync={onSync} onLogout={noop} />);
    expect(screen.queryByTestId(T.today.syncBadge)).toBeNull(); // nothing is waiting, so the pending badge cannot be the way in
    fireEvent.press(screen.getByTestId(T.today.deadBadge));
    expect(onSync).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId(T.today.list).props.refreshControl.props.refreshing).toBe(false));
  });

  it('pending badge reflects the outbox and the row shows the optimistic status', async () => {
    const { services, net } = await makeServices();
    await services.orders.refresh(NOW);
    net.set(false);
    await services.outbox.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 1, changes: { status: 'completed' } }, order());
    renderWith(services, <TodayScreen onOpen={noop} onSync={noop} onLogout={noop} />);
    expect(screen.getByTestId(T.today.syncBadge)).toHaveTextContent(/1 waiting to sync/);
    expect(screen.getByTestId('today.row.wo-1')).toHaveTextContent(/completed/);
  });
});

describe('OrderScreen', () => {
  it('offers only legal next steps and records a status change optimistically', async () => {
    const backend = new FakeBackend();
    backend.orders = [order({ status: 'assigned' })];
    const { services, net } = await makeServices({ backend });
    await services.orders.refresh(NOW);
    net.set(false);
    renderWith(services, <OrderScreen orderId="wo-1" onRecordReading={noop} />);
    expect(screen.queryByTestId('order.action.completed')).toBeNull();
    expect(screen.queryByTestId(T.order.recordReading)).toBeNull();
    fireEvent.press(screen.getByTestId('order.action.on_site'));
    await waitFor(() => expect(screen.getByTestId(T.order.status)).toHaveTextContent(/on site/));
    expect(screen.getByTestId(T.order.recordReading)).toBeTruthy();
    expect(services.outbox.stats().pending).toBe(1);
  });

  it('status change syncs immediately when online', async () => {
    const backend = new FakeBackend();
    backend.orders = [order({ status: 'assigned' })];
    const { services } = await makeServices({ backend });
    await services.orders.refresh(NOW);
    renderWith(services, <OrderScreen orderId="wo-1" onRecordReading={noop} />);
    fireEvent.press(screen.getByTestId('order.action.en_route'));
    await waitFor(() => expect(backend.orders[0].status).toBe('en_route'));
    await waitFor(() => expect(services.outbox.stats().pending).toBe(0));
  });

  it('unknown order id (stale deep link) shows a clear message', async () => {
    const { services } = await makeServices();
    renderWith(services, <OrderScreen orderId="wo-nope" onRecordReading={noop} />);
    expect(screen.getByTestId(T.order.notFound)).toBeTruthy();
  });
});

describe('ReadingScreen', () => {
  async function open() {
    const ctx = await makeServices();
    await ctx.services.orders.refresh(NOW);
    ctx.net.set(false);
    const onDone = jest.fn();
    renderWith(ctx.services, <ReadingScreen orderId="wo-1" onDone={onDone} />);
    await act(async () => {}); // draft restore
    return { ...ctx, onDone };
  }

  it('valid reading: shows usage, saves to the outbox with an ISO timestamp', async () => {
    const { services, onDone } = await open();
    fireEvent.changeText(screen.getByTestId(T.reading.input), '4790.5');
    expect(screen.getByTestId(T.reading.consumption)).toHaveTextContent(/270/);
    fireEvent.press(screen.getByTestId(T.reading.submit));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(services.outbox.list()[0].payload).toMatchObject({ value: 4790.5, read_at: '2026-12-29T04:00:00.000Z', override_reason: null });
  });

  it('a save that fails says so, keeps the reading, and works on retry', async () => {
    const { services } = await makeServices();
    await services.orders.refresh(NOW);
    const onDone = jest.fn();
    // what every phone did before D13: the id generator threw inside enqueue and the tap did nothing
    const enqueue = jest.spyOn(services.outbox, 'enqueue').mockRejectedValueOnce(new TypeError("Cannot read property 'getRandomValues' of undefined"));
    renderWith(services, <ReadingScreen orderId="wo-1" onDone={onDone} />);
    fireEvent.changeText(screen.getByTestId(T.reading.input), '4790.5');
    fireEvent.press(screen.getByTestId(T.reading.submit));
    expect(await screen.findByTestId(T.reading.saveError)).toBeOnTheScreen();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByTestId(T.reading.input).props.value).toBe('4790.5');
    fireEvent.press(screen.getByTestId(T.reading.submit));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId(T.reading.saveError)).toBeNull();
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('hard error blocks save', async () => {
    await open();
    fireEvent.changeText(screen.getByTestId(T.reading.input), '4790.55');
    expect(screen.getByTestId('reading.issue.too_many_decimals')).toBeTruthy();
    expect(screen.getByTestId(T.reading.submit)).toBeDisabled();
  });

  it('decimal shift needs confirmation AND a reason; editing the number clears confirmation', async () => {
    const { services, onDone } = await open();
    const input = screen.getByTestId(T.reading.input);
    fireEvent.changeText(input, '47905');
    expect(screen.getByTestId('reading.issue.possible_decimal_shift')).toHaveTextContent(/4790\.5/);
    expect(screen.getByTestId(T.reading.submit)).toBeDisabled();
    fireEvent.press(screen.getByTestId('reading.confirm.possible_decimal_shift'));
    expect(screen.getByTestId(T.reading.submit)).toBeDisabled(); // reason still missing
    fireEvent.changeText(screen.getByTestId(T.reading.reason), 'new meter, register confirmed');
    expect(screen.getByTestId(T.reading.submit)).toBeEnabled();
    fireEvent.changeText(input, '47906');
    expect(screen.getByTestId(T.reading.submit)).toBeDisabled();
    fireEvent.press(screen.getByTestId('reading.confirm.possible_decimal_shift'));
    fireEvent.press(screen.getByTestId(T.reading.submit));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(services.outbox.list()[0].payload.override_reason).toBe('new meter, register confirmed');
  });

  it('restores a draft after the app was killed', async () => {
    const ctx = await makeServices();
    await ctx.services.orders.refresh(NOW);
    await saveDraft(ctx.kv, { orderId: 'wo-1', raw: '4700', confirmed: [], reason: '', savedAt: NOW - 1000 });
    renderWith(ctx.services, <ReadingScreen orderId="wo-1" onDone={noop} />);
    await waitFor(() => expect(screen.getByTestId(T.reading.input).props.value).toBe('4700'));
  });

  it('confirm toggles are exposed as switches with state', async () => {
    await open();
    fireEvent.changeText(screen.getByTestId(T.reading.input), '6000');
    const sw = screen.getByTestId('reading.confirm.high_consumption');
    expect(sw.props.accessibilityRole).toBe('switch');
    expect(sw.props.accessibilityState).toEqual({ checked: false });
    fireEvent.press(sw);
    expect(screen.getByTestId('reading.confirm.high_consumption').props.accessibilityState).toEqual({ checked: true });
  });
});

describe('SyncScreen', () => {
  it('shows dead letters with their error and lets the technician discard', async () => {
    const { services, net } = await makeServices();
    const op = await services.outbox.enqueue('reading', 'wo-1', { work_order_id: 'wo-1', value: 1 });
    await services.outbox.drain({ sendBatch: async () => [{ op_id: op.op_id, status: 422, body: { detail: 'reading is lower than the previous reading' } }] });
    net.set(false);
    renderWith(services, <SyncScreen />);
    expect(screen.getByTestId(T.sync.dead)).toHaveTextContent(/Needs attention: 1/);
    expect(screen.getByTestId('sync.deadRow.wo-1')).toHaveTextContent(/lower than the previous/);
    expect(screen.getByTestId(T.sync.syncNow)).toBeDisabled(); // offline
    fireEvent.press(screen.getByTestId('sync.discard.wo-1'));
    await waitFor(() => expect(screen.getByTestId(T.sync.dead)).toHaveTextContent(/Needs attention: 0/));
  });

  it('sync now drains and reports the result', async () => {
    const { services, backend } = await makeServices();
    await services.outbox.enqueue('reading', 'wo-1', { work_order_id: 'wo-1', value: 4790.5, read_at: 'x' });
    renderWith(services, <SyncScreen />);
    fireEvent.press(screen.getByTestId(T.sync.syncNow));
    expect(await screen.findByTestId(T.sync.lastResult)).toHaveTextContent(/sent 1 · applied 1 · retrying 0/);
    expect(backend.readings).toHaveLength(1);
  });
});

describe('i18n', () => {
  afterEach(() => setLocale('en'));
  it('falls back to English for untranslated keys and interpolates', () => {
    setLocale('hi');
    expect(t('today.pending', { n: 3 })).toBe('3 सिंक होने बाकी');
    expect(t('sync.dead', { n: 2 })).toBe('Needs attention: 2');
  });
  it('tracks translation coverage (Hindi is partial by design for now)', () => {
    expect(missingKeys('en')).toEqual([]);
    expect(missingKeys('hi').length).toBeGreaterThan(0);
  });
});
