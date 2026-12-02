// Fixed fast-check seed so property tests are reproducible in CI.
// Override locally with FC_SEED=<n> to explore other seeds; the seed is logged on failure.
import fc from 'fast-check';

const seed = process.env.FC_SEED !== undefined ? Number(process.env.FC_SEED) : 20261202;
fc.configureGlobal({ seed, numRuns: Number(process.env.FC_RUNS ?? 200) });
