import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import { contextAnswerSourceDetails } from './context-answer-source-details';
import { formatDate } from './format';
import { colors, fonts, rule, typography } from './theme';

export function CoachAnswer({ snapshot }: { snapshot: ContextAnswerSnapshot }) {
  const [fullAnswer, setFullAnswer] = useState(false);
  const [sources, setSources] = useState(false);
  const [citation, setCitation] = useState<string | null>(null);
  const [first, ...remaining] = snapshot.answer.findings;
  const [limit, ...otherLimits] = [...new Set([...snapshot.answer.limitations, ...snapshot.packet.limitations])];
  const ids = [...new Set(snapshot.answer.findings.flatMap((finding) => finding.evidenceIds))];

  return (
    <View style={styles.group}>
      <Text style={typography.meta}>
        Saved answer · {formatDate(snapshot.createdAt)} · {snapshot.modelId}
      </Text>
      <Text style={typography.body}>{first?.text}</Text>
      {limit ? <Text style={typography.note}>{limit}</Text> : null}
      {remaining.length || otherLimits.length ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: fullAnswer }}
            hitSlop={12}
            onPress={() => setFullAnswer((current) => !current)}
          >
            <Text style={styles.link}>{fullAnswer ? 'Hide full answer and limits' : 'Full answer and limits →'}</Text>
          </Pressable>
          {fullAnswer ? (
            <View style={styles.group}>
              {remaining.map((finding, index) => (
                <Text key={index} style={typography.body}>
                  {finding.text}
                </Text>
              ))}
              {otherLimits.map((item, index) => (
                <Text key={index} style={typography.note}>
                  {item}
                </Text>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      <View style={rule.light} />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: sources }}
        hitSlop={12}
        onPress={() => {
          setSources((current) => !current);
          setCitation(null);
        }}
      >
        <Text style={styles.link}>{sources ? 'Hide sources' : 'Sources →'}</Text>
      </Pressable>
      {sources ? (
        <View style={styles.group}>
          {snapshot.answer.findings.map((finding, index) => (
            <Text key={index} style={typography.meta}>
              Finding {index + 1}: {finding.evidenceIds.join(', ')}
            </Text>
          ))}
          {ids.map((id) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={`Show source ${id}`}
              accessibilityState={{ expanded: citation === id }}
              hitSlop={12}
              onPress={() => setCitation(id)}
            >
              <Text style={styles.link}>Source: {id}</Text>
            </Pressable>
          ))}
          {citation ? (
            <View style={styles.group}>
              <Text style={typography.signal}>Source: {citation}</Text>
              {contextAnswerSourceDetails(snapshot.packet, citation).map((detail, index) => (
                <Text key={index} style={typography.note}>
                  {detail}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 16 },
  link: { color: colors.ink, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 20 }
});
