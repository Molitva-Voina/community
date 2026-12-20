const test = require('node:test');
const assert = require('node:assert/strict');
const { activityForGroups } = require('../src/services/group-activity');

test('only visible public groups contribute published posts and active members during the last month', async () => {
  const items = [
    { id: '2', groupType: 'PUBLIC' },
    { id: '3', groupType: 'INVITE_ONLY' },
  ];
  const model = (key, status, count) => ({
    groupBy: async ({ where }) => {
      assert.deepEqual(where.groupId.in, [2n]);
      assert.equal(where.status, status);
      assert.ok(Math.abs(Date.now() - where[key].gte.getTime() - 30 * 86400000) < 5000);
      return [{ groupId: 2n, _count: { _all: count } }];
    },
  });
  await activityForGroups(items, {
    groupMember: model('joinedAt', 'ACTIVE', 4),
    post: model('createdAt', 'PUBLISHED', 3),
  });
  assert.equal(items[0].newMembers, 4);
  assert.equal(items[0].recentPosts, 3);
  assert.equal(items[1].newMembers, undefined);
});
