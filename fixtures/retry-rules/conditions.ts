// The conditions of the retry rules of fixtures/retry-rules.config.ts. Each
// one matches a word the failures throw, or a token no error message holds:
// finding a token in anything Loupe writes means a condition leaked.
export const TOKENS = {
  config: 'zz-loupe-config-condition',
  project: 'zz-loupe-project-condition',
  describe: 'zz-loupe-describe-condition',
} as const;

export const CONDITIONS = {
  config: new RegExp(`RULEMATCH|${TOKENS.config}`),
  project: new RegExp(`RULEMATCH|${TOKENS.project}`),
  describe: new RegExp(`BLOCKMATCH|${TOKENS.describe}`),
};
