import { writeFileSync } from 'node:fs';

// A positive control of the leak canary (test/leak.integration.test.ts): writes
// Playwright's metadata, `gitDiff` included, to LOUPE_FIXTURE_METADATA_DUMP, to
// prove that what Loupe must never write was within its reach.
export default class MetadataDumpReporter {
  onBegin(config) {
    writeFileSync(process.env.LOUPE_FIXTURE_METADATA_DUMP, JSON.stringify(config.metadata));
  }

  printsToStdio() {
    return false;
  }
}
