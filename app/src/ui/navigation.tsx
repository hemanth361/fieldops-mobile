import { NavigationContainer, type LinkingOptions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { parseDeepLink } from '../core/deeplink';
import type { PickPhoto } from '../core/photos';
import { boot, type Services } from '../services/AppServices';
import { ServicesProvider } from './AppContext';
import { LoginScreen } from './screens/LoginScreen';
import { OrderScreen } from './screens/OrderScreen';
import { ReadingScreen } from './screens/ReadingScreen';
import { SyncScreen } from './screens/SyncScreen';
import { TodayScreen } from './screens/TodayScreen';

export type Stack = { Today: undefined; Order: { orderId: string }; Reading: { orderId: string }; Sync: undefined };
const Nav = createNativeStackNavigator<Stack>();

/** Deep links go through our allow-list parser, not React Navigation's permissive path matching. */
const linking: LinkingOptions<Stack> = {
  prefixes: ['fieldops://', 'https://fieldops.example.com'],
  getStateFromPath: (path) => {
    const r = parseDeepLink(`fieldops://${path.replace(/^\//, '')}`);
    if (!r) return undefined;
    if (r.screen === 'order') return { routes: [{ name: 'Today' }, { name: 'Order', params: { orderId: r.orderId } }] };
    if (r.screen === 'sync') return { routes: [{ name: 'Today' }, { name: 'Sync' }] };
    return { routes: [{ name: 'Today' }] };
  },
};

export function Root({ services, pickPhoto }: { services: Services; pickPhoto?: PickPhoto }) {
  const [state, setState] = useState<'booting' | 'signedOut' | 'signedIn'>('booting');

  useEffect(() => {
    services.api.tokens.onLogout = () => setState('signedOut');
    void boot(services).then(({ signedIn }) => setState(signedIn ? 'signedIn' : 'signedOut'));
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void services.sync.kick());
    return () => {
      sub.remove();
      services.sync.stop();
    };
  }, [services]);

  if (state === 'booting') {
    return (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }
  return (
    <ServicesProvider services={services}>
      {state === 'signedOut' ? (
        // a deep link opened while signed out lands on login; we do not navigate to data we cannot load
        <LoginScreen onSignedIn={() => setState('signedIn')} />
      ) : (
        <NavigationContainer linking={linking}>
          <Nav.Navigator>
            <Nav.Screen name="Today" options={{ title: 'Today' }}>
              {({ navigation }) => (
                <TodayScreen
                  onOpen={(orderId) => navigation.navigate('Order', { orderId })}
                  onSync={() => navigation.navigate('Sync')}
                  onLogout={() => void services.api.tokens.logout()}
                />
              )}
            </Nav.Screen>
            <Nav.Screen name="Order" options={{ title: 'Work order' }}>
              {({ route, navigation }) => (
                <OrderScreen orderId={route.params.orderId} onRecordReading={() => navigation.navigate('Reading', { orderId: route.params.orderId })} />
              )}
            </Nav.Screen>
            <Nav.Screen name="Reading" options={{ title: 'Reading' }}>
              {({ route, navigation }) => <ReadingScreen orderId={route.params.orderId} onDone={() => navigation.goBack()} pickPhoto={pickPhoto} />}
            </Nav.Screen>
            <Nav.Screen name="Sync" component={SyncScreen} />
          </Nav.Navigator>
        </NavigationContainer>
      )}
    </ServicesProvider>
  );
}
