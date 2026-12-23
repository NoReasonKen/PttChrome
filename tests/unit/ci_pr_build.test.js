// Every PR builds the app: deploy.yml builds only after the merge, so a dependency update that
// merges by itself could otherwise break the build unnoticed. test-unit carries the step
// because it is a required check with time to spare (docs/ci-test-splitting.md).
import fs from "node:fs";
import path from "node:path";

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", file), "utf8");
const jobIn = (file, name) => read(file).split(/^ {2}(?=[a-z][\w-]*:\n)/m).find((part) => part.startsWith(`${name}:\n`));
const stepsOf = (body) => body.split(/^ {6}- /m).slice(1);
const KEY = /^ {10}FIREBASE_API_KEY: (\S+)$/m;

test("test-unit builds the app after the unit tests, also when they failed", () => {
  const steps = stepsOf(jobIn("test.yml", "test-unit"));
  const unit = steps.findIndex((step) => /^\s*yarn test:unit$/m.test(step));
  const build = steps.findIndex((step) => /\byarn build$/m.test(step));
  expect(unit).toBeGreaterThan(-1);
  expect(build).toBeGreaterThan(unit);
  expect(steps[build]).toMatch(/^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
});

test("a failed build fails the job, and PR CI sees no secret", () => {
  expect(read("test.yml")).not.toContain("continue-on-error");
  expect(read("test.yml")).not.toContain("secrets.");
  expect(read("pr.yml")).not.toContain("secrets");
});

test("the trial builds with the same placeholder key, in its checks job only", () => {
  const key = KEY.exec(jobIn("test.yml", "test-unit"))?.[1];
  expect(key).toMatch(/placeholder/);
  expect(KEY.exec(jobIn("trial.yml", "rest"))?.[1]).toBe(key);
  expect(jobIn("trial.yml", "unit")).not.toMatch(/yarn build|FIREBASE_API_KEY/);
});
