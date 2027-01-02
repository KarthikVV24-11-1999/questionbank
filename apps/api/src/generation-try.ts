import { validateProposedContent } from './contexts/content/public/index.js';
import { tryGeneration } from './contexts/generation/public/composition.js';
import { anthropicApiKeyFromProcessEnv } from './platform/config/config.js';

/**
 * `pnpm --filter @questionbank/api generation:try "<topic>"`, run by the owner with their own key: three questions proposed on one topic, printed with what
 * the checks made of them and what it all cost. It writes nothing anywhere and is part of no test: it spends money.
 */
async function main(): Promise<number> {
  const topic = process.argv.slice(2).join(' ').trim();
  const apiKey = anthropicApiKeyFromProcessEnv();
  if (topic.length === 0 || apiKey === undefined) {
    console.log(topic.length === 0 ? 'usage: generation:try <topic>' : 'The provider key is not set in this environment, so there is nothing to try.');
    return 2;
  }
  await tryGeneration({ apiKey, topic, validate: validateProposedContent, write: (line) => console.log(line) });
  return 0;
}

process.exitCode = await main();
