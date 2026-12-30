import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import { HttpError, NetworkError } from '../../core/errors';
import { t } from '../../i18n';
import { useServices } from '../AppContext';
import { Button } from '../components/Button';
import { T } from '../testIDs';
import { s } from '../theme';

export function LoginScreen({ onSignedIn }: { onSignedIn: () => void }) {
  const { api, orders, clock } = useServices();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api.login(username.trim(), password);
      await orders.refresh(clock.now()).catch(() => undefined); // list screen shows its own error
      onSignedIn();
    } catch (e) {
      setError(e instanceof HttpError && e.status === 401 ? t('login.failed') : e instanceof NetworkError ? t('login.offline') : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView testID={T.login.screen} style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Text style={s.h1} accessibilityRole="header">
        {t('login.title')}
      </Text>
      <View>
        <Text style={s.label}>{t('login.username')}</Text>
        <TextInput
          testID={T.login.username}
          accessibilityLabel={t('login.username')}
          style={s.input}
          autoCapitalize="none"
          autoCorrect={false}
          value={username}
          onChangeText={setUsername}
        />
        <Text style={s.label}>{t('login.password')}</Text>
        <TextInput
          testID={T.login.password}
          accessibilityLabel={t('login.password')}
          style={s.input}
          secureTextEntry
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={submit}
        />
        {error ? (
          <Text testID={T.login.error} style={s.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Button testID={T.login.submit} label={t('login.submit')} onPress={submit} busy={busy} disabled={!username || !password} />
      </View>
    </KeyboardAvoidingView>
  );
}
