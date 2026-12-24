// Attach a JSON diagnostic as a file in the test's output directory, which CI
// uploads: of an inline attachment the CI log prints the first lines only.
const { writeFile } = require('node:fs/promises');

async function attachJson(testInfo, name, value) {
  const path = testInfo.outputPath(`${name}.json`);
  await writeFile(path, JSON.stringify(value, null, 2));
  await testInfo.attach(name, { path, contentType: 'application/json' });
}

module.exports = { attachJson };
