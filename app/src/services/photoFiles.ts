import * as FileSystem from 'expo-file-system';
import { mimeFromUri, type PhotoFiles } from '../core/photos';

/**
 * Durable photo storage. The camera returns a URI in the cache directory, which Android and iOS may clear under
 * storage pressure while the reading is still queued offline: copy it into documentDirectory first.
 */
const DIR = `${FileSystem.documentDirectory}photos/`;

export const expoPhotoFiles: PhotoFiles = {
  async persist(srcUri) {
    await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => undefined);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${srcUri.split('.').pop()?.split('?')[0] ?? 'jpg'}`;
    const dest = DIR + name;
    await FileSystem.copyAsync({ from: srcUri, to: dest });
    const info = await FileSystem.getInfoAsync(dest);
    return { uri: dest, bytes: info.exists ? (info.size ?? 0) : 0, mime: mimeFromUri(dest) };
  },
  async body(uri) {
    // fetch(file://) hands back a native-backed Blob: no 5 MB base64 string in the JS heap
    return (await fetch(uri)).blob();
  },
  async remove(uri) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  },
  async list() {
    const names = await FileSystem.readDirectoryAsync(DIR).catch(() => [] as string[]);
    const out: { uri: string; modifiedAt: number }[] = [];
    for (const n of names) {
      const info = await FileSystem.getInfoAsync(DIR + n);
      if (info.exists) out.push({ uri: DIR + n, modifiedAt: (info.modificationTime ?? 0) * 1000 });
    }
    return out;
  },
};
