import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import type { KV } from '../core/types';
import type { Connectivity } from './syncScheduler';

export const asyncStorageKV: KV = {
  get: (k) => AsyncStorage.getItem(k),
  set: (k, v) => AsyncStorage.setItem(k, v),
  remove: (k) => AsyncStorage.removeItem(k),
};

/**
 * "Connected" is not "online": captive portals and dead cellular links report isConnected=true.
 * isInternetReachable is null until NetInfo has probed; treat null as online and let requests decide.
 */
export function netInfoConnectivity(): Connectivity {
  let online = true;
  const listeners = new Set<(o: boolean) => void>();
  NetInfo.addEventListener((st) => {
    const next = !!st.isConnected && st.isInternetReachable !== false;
    if (next !== online) {
      online = next;
      for (const fn of listeners) fn(online);
    }
  });
  return {
    isOnline: () => online,
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
