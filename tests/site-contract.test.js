const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
test('Site contract for src/services/miracles-service.js (1)', () => {
  const service = readFileSync(join(__dirname, '../src/services/miracles-service.js'), 'utf8');
  assert.match(service, /trustedAuthor \? 'PUBLISHED' : 'PENDING'/);
  assert.match(service, /publishedByPlatform: true/);
});
test('Site contract for src/services/conversations-service.js (2)', () => {
  const service = readFileSync(join(__dirname, '../src/services/conversations-service.js'), 'utf8');
  assert.match(service, /items: await withMemberProfiles\(ordered\)/);
  assert.match(service, /return withMemberProfiles\(conversation\)/);
});
