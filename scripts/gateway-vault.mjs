import { runPrivateCommand } from './private-command.mjs';

const item = ['health-coach', '--vault', 'Dev'];
const field = 'AI_GATEWAY_API_KEY';

function readItem(run) {
  return JSON.parse(run('op', ['item', 'get', ...item, '--format', 'json']));
}

export function readVaultKey(run = runPrivateCommand) {
  return readItem(run).fields.find(({ label }) => label === field)?.value;
}

// The item is piped through a shell so the key never appears in process arguments;
// `op` only reads a template from a real pipe.
export function saveVaultKey(key, run = runPrivateCommand) {
  const template = readItem(run);
  const fields = template.fields.filter(({ label }) => label !== field);
  fields.push({ id: field, label: field, type: 'CONCEALED', value: key });
  run('sh', ['-c', 'cat | op item edit health-coach --vault Dev'], { input: JSON.stringify({ ...template, fields }) });
}
