import { useEffect, useRef, useState } from 'react';
import { AppState, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { fixedContextQuestion } from '@health-coach/health-core/lab-context-answer';
import type { ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import { ActionButton } from './action-button';
import { CoachAnswer } from './coach-answer';
import { generateContextAnswer, readLatestContextAnswer } from './read-context-answer';
import { ScreenLead } from './screen-lead';
import { colors, layout, typography } from './theme';

export function CoachScreen() {
  const [snapshot, setSnapshot] = useState<ContextAnswerSnapshot | null>(null);
  const [busy, setBusy] = useState<'latest' | 'generate' | null>(null);
  const [error, setError] = useState<{ message: string; action: 'latest' | 'generate' } | null>(null);
  const request = useRef(0);
  const pending = useRef(false);

  async function load(action: 'latest' | 'generate') {
    if (!__DEV__ || pending.current) return;
    pending.current = true;
    const current = ++request.current;
    setSnapshot(null);
    setError(null);
    setBusy(action);
    try {
      const next = await (action === 'generate' ? generateContextAnswer() : readLatestContextAnswer());
      if (current === request.current) setSnapshot(next);
    } catch (cause) {
      if (current === request.current)
        setError({
          action,
          message:
            action === 'latest'
              ? 'Couldn’t load the saved answer.'
              : cause instanceof Error
                ? cause.message
                : 'The answer could not be generated.'
        });
    } finally {
      if (current === request.current) {
        pending.current = false;
        setBusy(null);
      }
    }
  }

  useEffect(() => {
    void load('latest');
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load('latest');
    });
    return () => {
      request.current += 1;
      pending.current = false;
      subscription.remove();
    };
  }, []);

  return (
    <ScrollView
      contentContainerStyle={layout.screen}
      refreshControl={
        __DEV__ ? (
          <RefreshControl colors={[colors.ink]} refreshing={busy === 'latest'} onRefresh={() => void load('latest')} />
        ) : undefined
      }
    >
      <ScreenLead context="Coach" headline="Explore one answer." />
      {__DEV__ ? (
        <>
          <View style={styles.group}>
            <Text style={typography.context}>Prepared case</Text>
            <View style={styles.question}>
              <Text style={typography.body}>{fixedContextQuestion}</Text>
            </View>
            {snapshot ? <CoachAnswer key={snapshot.id} snapshot={snapshot} /> : null}
            {busy === 'latest' ? <Text style={typography.note}>Checking for a saved answer…</Text> : null}
            {error ? (
              <View style={styles.group}>
                <Text role="alert" style={typography.note}>
                  {error.message}
                </Text>
                <ActionButton
                  label="Try again"
                  variant="secondary"
                  disabled={busy !== null}
                  onPress={() => void load(error.action)}
                />
              </View>
            ) : null}
          </View>
          <ActionButton
            label={busy === 'generate' ? 'Running prepared case…' : 'Run prepared case'}
            disabled={busy !== null}
            onPress={() => void load('generate')}
          />
        </>
      ) : (
        <Text style={typography.note}>Case preparation is unavailable in this build.</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  group: { gap: 20 },
  question: { backgroundColor: colors.surface, borderRadius: 12, padding: 16 }
});
