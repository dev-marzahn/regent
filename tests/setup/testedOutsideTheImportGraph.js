const requiredByTests = [
  "**/cli/**",
  "**/custom-server.js",
  "**/src/mitm/**",
  "**/src/lib/appDir.cjs",
  "**/src/shared/constants/mitmToolHosts.js",
  "**/open-sse/utils/maskSecrets.cjs",
  "**/open-sse/translator/concerns/leftOutImages.cjs",
];

const runByTestsAsProcesses = [
  "**/scripts/build-kotlin.mjs",
  "**/scripts/purge-plaintext-backups.mjs",
  "**/scripts/rotate-credentials-key.mjs",
  "**/scripts/ci/check-changed.sh",
  "**/scripts/ci/check-pr.sh",
  "**/scripts/ci/coverage-ratchet.mjs",
  "**/scripts/ci/coverage-summary.mjs",
  "**/scripts/ci/diff-coverage.mjs",
  "**/scripts/ci/docker-image-verify.sh",
  "**/scripts/ci/floating-tags.mjs",
  "**/scripts/ci/heavy-junit-reporter.mjs",
  "**/scripts/ci/move-image-tags.sh",
  "**/scripts/ci/push-image-layer.sh",
  "**/scripts/ci/stable-image.sh",
];

export const testedOutsideTheImportGraph = [
  "**/bun.lock",
  "**/kotlin/**",
  ...requiredByTests,
  ...runByTestsAsProcesses,
];
