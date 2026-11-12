import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import { ActionButton } from './action-button';
import { CitedContextAnswer } from './cited-context-answer';
import { readPrivateContext } from './read-private-context';
import { SectionHeading } from './section-heading';
import { rule, typography } from './theme';

export function PrivateContextCase() {
  const [packet, setPacket] = useState<ContextPacket | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const pending = useRef(false);
  useEffect(
    () => () => {
      request.current += 1;
    },
    []
  );
  if (!__DEV__) return null;

  async function load() {
    if (pending.current) return;
    pending.current = true;
    const current = ++request.current;
    setPacket(null);
    setError(null);
    setBusy(true);
    try {
      const next = await readPrivateContext();
      if (current === request.current) setPacket(next);
    } catch (error) {
      if (current === request.current)
        setError(error instanceof Error ? error.message : 'The private case could not be loaded.');
    } finally {
      if (current === request.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <View style={styles.group}>
      <View style={rule.light} />
      <SectionHeading title="Prepared private case" />
      <Text style={typography.note}>
        Development only. Inspect the prepared laboratory and notes sources with the last 14 completed days of steps and
        recorded sleep. You can then explicitly request a cited AI answer to the fixed question.
      </Text>
      <ActionButton
        label={busy ? 'Loading private case…' : packet ? 'Reload private case' : 'Load private case'}
        disabled={busy}
        variant="secondary"
        onPress={() => void load()}
      />
      {packet ? <CitedContextAnswer packet={packet} /> : null}
      {error ? (
        <Text role="alert" style={typography.alert}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({ group: { gap: 16 } });
