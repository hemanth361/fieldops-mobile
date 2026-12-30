import React from 'react';
import { ActivityIndicator, Pressable, Text } from 'react-native';
import { s } from '../theme';

interface Props {
  testID: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: 'primary' | 'danger' | 'quiet';
}

/** testID doubles as accessibility id on both platforms (D6); label is what a screen reader announces. */
export function Button({ testID, label, onPress, disabled, busy, tone = 'primary' }: Props) {
  const bg = tone === 'danger' ? '#C62828' : tone === 'quiet' ? '#5B6470' : undefined;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={[s.button, bg ? { backgroundColor: bg } : null, disabled || busy ? s.buttonDisabled : null]}
    >
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.buttonText}>{label}</Text>}
    </Pressable>
  );
}
