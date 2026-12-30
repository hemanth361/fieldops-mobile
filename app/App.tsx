import * as ImagePicker from 'expo-image-picker';
import { StatusBar } from 'expo-status-bar';
import React, { useMemo } from 'react';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import type { PickPhoto } from './src/core/photos';
import { createServices } from './src/services/AppServices';
import { asyncStorageKV, deviceRandomBytes, netInfoConnectivity } from './src/services/adapters';
import { expoPhotoFiles } from './src/services/photoFiles';
import { Root } from './src/ui/navigation';

// Android emulator reaches the host machine at 10.0.2.2; CI and device builds set EXPO_PUBLIC_API_URL.
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8000';

/**
 * quality < 1 forces a JPEG re-encode: iPhones otherwise hand back HEIC (which the API rejects with 415), and the
 * re-encode drops EXIF, including the GPS position of a customer's home.
 */
const pickPhoto: PickPhoto = async () => {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) return { status: 'denied', canAskAgain: perm.canAskAgain };
  const res = await ImagePicker.launchCameraAsync({ quality: 0.5, exif: false, mediaTypes: ['images'] });
  return res.canceled ? { status: 'cancelled' } : { status: 'ok', uri: res.assets[0].uri };
};

export default function App() {
  const services = useMemo(() => createServices({ baseUrl: API_URL, kv: asyncStorageKV, net: netInfoConnectivity(), randomBytes: deviceRandomBytes, photos: expoPhotoFiles }), []);
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="dark" />
      <Root services={services} pickPhoto={pickPhoto} />
    </SafeAreaProvider>
  );
}
