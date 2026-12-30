import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Linking } from 'react-native';
import { saveDraft } from '../../core/drafts';
import type { PickResult } from '../../core/photos';
import { boot } from '../../services/AppServices';
import { ReadingScreen } from '../screens/ReadingScreen';
import { SyncScreen } from '../screens/SyncScreen';
import { T } from '../testIDs';
import { MemPhotoFiles, makeServices, NOW, renderWith } from './harness';

async function open(results: PickResult[] = [{ status: 'ok', uri: 'file:///cache/ImagePicker/a.jpg' }]) {
  const photos = new MemPhotoFiles();
  const ctx = await makeServices({ photos });
  await ctx.services.orders.refresh(NOW);
  ctx.net.set(false);
  const pick = jest.fn(async () => results.shift() ?? { status: 'cancelled' as const });
  const onDone = jest.fn();
  renderWith(ctx.services, <ReadingScreen orderId="wo-1" onDone={onDone} pickPhoto={pick} />);
  await act(async () => {});
  return { ...ctx, photos, pick, onDone };
}

async function press(id: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(id));
  });
}

describe('photo evidence on the reading screen', () => {
  it('end to end: photo copied to app storage, queued before the reading, uploaded, reference rewritten, file deleted', async () => {
    const { services, backend, photos, net, onDone } = await open();
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.photoPreview).props.source).toEqual({ uri: 'file:///docs/photos/1.jpg' });
    expect(screen.getByTestId(T.reading.photoPreview).props.accessibilityLabel).toMatch(/117 KB/);
    fireEvent.changeText(screen.getByTestId(T.reading.input), '4790.5');
    await press(T.reading.submit);
    await waitFor(() => expect(onDone).toHaveBeenCalled());

    const [photoOp, readingOp] = services.outbox.list();
    expect(photoOp.kind).toBe('photo');
    expect(readingOp.payload.photo_id).toBe(`local:${photoOp.op_id}`); // never the device path

    net.set(true);
    await act(async () => {
      await services.outbox.drain(services.sync['transport']);
    });
    expect(backend.photos).toEqual([{ key: photoOp.op_id, type: 'image/jpeg', bytes: 120_000 }]);
    expect(backend.readings[0].photo_id).toBe('ph_1');
    expect(photos.files.size).toBe(0); // uploaded: local copy removed
  });

  it('cancelling the camera keeps the previous photo', async () => {
    const { photos } = await open([{ status: 'ok', uri: 'file:///cache/a.jpg' }, { status: 'cancelled' }]);
    await press(T.reading.photo);
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.photoPreview)).toBeTruthy();
    expect(photos.files.size).toBe(1);
  });

  it('a retake replaces the old file instead of leaking it', async () => {
    const { photos } = await open([{ status: 'ok', uri: 'file:///cache/a.jpg' }, { status: 'ok', uri: 'file:///cache/b.jpg' }]);
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.photo)).toHaveTextContent(/Retake/);
    await press(T.reading.photo);
    expect([...photos.files.keys()]).toEqual(['file:///docs/photos/2.jpg']);
  });

  it('remove deletes the file and the preview', async () => {
    const { photos } = await open();
    await press(T.reading.photo);
    await press(T.reading.photoRemove);
    expect(screen.queryByTestId(T.reading.photoPreview)).toBeNull();
    expect(photos.files.size).toBe(0);
  });

  it('an oversize or HEIC photo is refused with a reason and not kept', async () => {
    const { photos } = await open([{ status: 'ok', uri: 'file:///cache/huge.jpg' }, { status: 'ok', uri: 'file:///cache/x.heic' }]);
    photos.next = { bytes: 9 * 1024 * 1024 };
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.photoError)).toHaveTextContent(/9\.0 MB; the limit is 5 MB/);
    photos.next = { mime: 'image/heic' };
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.photoError)).toHaveTextContent(/image\/heic is not supported/);
    expect(screen.queryByTestId(T.reading.photoPreview)).toBeNull();
    expect(photos.files.size).toBe(0);
  });

  it('camera denied (can ask again): explains the reading can still be saved, no Settings button', async () => {
    await open([{ status: 'denied', canAskAgain: true }]);
    await press(T.reading.photo);
    expect(screen.getByTestId(T.reading.cameraDenied)).toHaveTextContent(/still save the reading/);
    expect(screen.queryByTestId(T.reading.openSettings)).toBeNull();
    fireEvent.changeText(screen.getByTestId(T.reading.input), '4790.5');
    expect(screen.getByTestId(T.reading.submit)).toBeEnabled();
  });

  it('camera permanently denied: offers Settings, because the OS will not show the prompt again', async () => {
    const spy = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await open([{ status: 'denied', canAskAgain: false }, { status: 'ok', uri: 'file:///cache/a.jpg' }]);
    await press(T.reading.photo);
    await press(T.reading.openSettings);
    expect(spy).toHaveBeenCalled();
    await press(T.reading.photo); // came back from Settings with access on
    expect(screen.queryByTestId(T.reading.cameraDenied)).toBeNull();
    expect(screen.getByTestId(T.reading.photoPreview)).toBeTruthy();
  });

  it('the photo survives the app being killed mid-entry (draft keeps the durable copy)', async () => {
    const photos = new MemPhotoFiles();
    const ctx = await makeServices({ photos });
    await ctx.services.orders.refresh(NOW);
    const stored = await photos.persist('file:///cache/a.jpg');
    await saveDraft(ctx.kv, { orderId: 'wo-1', raw: '4790.5', confirmed: [], reason: '', photo: stored, savedAt: NOW - 1000 });
    renderWith(ctx.services, <ReadingScreen orderId="wo-1" onDone={() => {}} pickPhoto={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId(T.reading.photoPreview).props.source).toEqual({ uri: stored.uri }));
  });

  it('no camera button in a build without photo storage', async () => {
    const ctx = await makeServices();
    await ctx.services.orders.refresh(NOW);
    renderWith(ctx.services, <ReadingScreen orderId="wo-1" onDone={() => {}} pickPhoto={jest.fn()} />);
    await act(async () => {});
    expect(screen.queryByTestId(T.reading.photo)).toBeNull();
  });
});

describe('boot sweeps orphaned photo files', () => {
  it('keeps files referenced by queued photos', async () => {
    const photos = new MemPhotoFiles();
    const ctx = await makeServices({ photos });
    const kept = await photos.persist('a');
    await ctx.services.outbox.enqueue('photo', 'wo-1', { ...kept });
    const old = await photos.persist('b');
    photos.list = async () => [
      { uri: kept.uri, modifiedAt: 0 },
      { uri: old.uri, modifiedAt: 0 },
    ];
    await boot(ctx.services);
    ctx.services.sync.stop();
    expect([...photos.files.keys()]).toEqual([kept.uri]);
  });
});

describe('SyncScreen retry', () => {
  it('a dead op can be retried as-is', async () => {
    const { services, net } = await makeServices();
    const op = await services.outbox.enqueue('reading', 'wo-1', { work_order_id: 'wo-1', value: 1 });
    await services.outbox.drain({ sendBatch: async () => [{ op_id: op.op_id, status: 422, body: { detail: 'x' } }] });
    net.set(false);
    renderWith(services, <SyncScreen />);
    await press('sync.retry.wo-1');
    expect(services.outbox.list()[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(screen.queryByTestId('sync.deadRow.wo-1')).toBeNull();
  });
});
