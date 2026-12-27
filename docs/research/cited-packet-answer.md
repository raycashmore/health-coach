# Cited packet answer

[RAY-285](https://linear.app/cashmore/issue/RAY-285) adds a bounded answer to the
development Android packet inspection path. The question is “What do my latest
lab results mean alongside my recent activity and notes?”

The packet alone is the comparison baseline. Its lack of added usefulness does
not establish whether an AI answer helps. That remains an owner evaluation.

## Local implementation

Generation loads the configured prepared case with the recent activity snapshot,
then preserves the exact returned packet and prompt before dispatch. There is no
new retrieval method or general chat. Findings use the existing structured answer
contract and source IDs. Source status, omissions and limitations stay with the
answer. Citations can be opened in Android to inspect their provenance.

Snapshots retain input, source context, frozen labels, prompt/version, model,
answer, tokens, latency and estimated generation cost. Separate append-only review
records retain packet usefulness, answer usefulness and explicit human checks.
An unanswered check stays unknown. Citation validity does not prove claim support.
Unreviewed retrieval labels do not produce accepted retrieval scores.

Replay loads the saved result without a model call. The phone rereads recent
activity; the server compares it with the frozen activity and rechecks the manifest
and current sources against the original packet. Changed or unverifiable activity,
correction or deletion invalidates
old answers; it requires preparing the current case and generating a new answer.
The old snapshot remains private historical evidence and is withheld from the
current answer view. Replay does not rerun a provider or measure a new generation's
quality or latency.

The four synthetic case-family tests use deterministic fake answers: answerable,
missing context, conflicting context and corrected evidence. They verify software
contracts, not model quality, clinical validity or owner usefulness.

## Execution boundary

The route is absent outside development and requires the configured owner's
verified session. It is disabled until `HEALTH_COACH_LAB_ANSWER_CONFIG` names an
explicitly approved local configuration. No configuration or approval is created
automatically. Keep the configuration and output under ignored private storage.

After the owner agrees the exact existing source subset, output location,
destination and spending limit, prepare a configuration with these fields:

```json
{
  "approved": true,
  "destination": "vercel-ai-gateway/openai",
  "modelId": "openai/gpt-6.1-terra",
  "reasoning": "medium",
  "sourceManifestSha256": "<SHA-256 of the approved prepared-case manifest>",
  "outputDirectory": "<absolute path to a dedicated ignored private directory>",
  "allowanceUsd": 0.5,
  "maxCalls": 5,
  "labels": null
}
```

These values describe a proposed bound, not spending authorization. The existing
prepared-case path remains `HEALTH_COACH_PRIVATE_CASE_PATH`. Do not change source
scope to make a case fit. Freeze relevant/conflicting passage labels before
evaluating retrieval; `labels: null` explicitly leaves it unscored.

The reused model is checked against the public Gateway catalogue before calls.
The baseline uses medium reasoning, at most 12,000 bounded input tokens and 6,000
output tokens, zero SDK retries, OpenAI-only routing, provider storage disabled and
SDK telemetry disabled. Current catalogue prices were checked on 12 November
2026: USD 1/M input and USD 5/M output. The
[provider model documentation](https://developers.openai.com/api/docs/models/gpt-6.1-terra)
and existing baseline govern the model choice. No new model comparison is claimed.

Each dispatched call reserves USD 0.10 durably, retains that reservation after
completion, and checks both total allowance and call count under a lock. Unknown
provider outcomes block further calls pending explicit review. A process crash
can retain the lock; do not remove it or reset the ledger to retry automatically.
The generation estimate excludes Gateway fees and other account charges; the
local ledger is a workload control, not an account-wide spending cap.

No prompts, answers or private source bodies are exported to Langfuse or general
logs by this path. Existing safe-metadata tracing remains separate. Evaluation
keeps usefulness, support and operational measurements distinct, consistent with
[Langfuse's metric guidance](https://langfuse.com/academy/evaluate/choosing-what-to-evaluate).

## Owner check

Generate one answer. The app first shows its exact evidence packet while keeping
the answer hidden. Rate that packet, then reveal the answer and inspect its citations,
then explain one finding and one limit without coaching. Rate the answer Useful,
Not useful or Concerning; record actual claim support and visible gaps separately.
Compare with the packet alone. Use one case family, one owner review and one
concrete correction pass, then stop. No added value is a valid result.

Private execution, real Android answer use and human acceptance remain unverified
until the approved run is observed. Local tests and builds cannot close them.
