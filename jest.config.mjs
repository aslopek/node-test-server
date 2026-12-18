/** @type {import('jest').Config} */
export default {
  verbose: true,
  maxWorkers: 1,
  testMatch: [
    '**/*.test.ts',
    '**/*.unit-test.ts',
    '**/*.integration-test.ts'
  ],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
  },
};
