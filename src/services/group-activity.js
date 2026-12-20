// The IDs come only from the visible page. No identities or private posts leave this service.
async function activityForGroups(items, db) {
  const publicItems = items.filter((item) => item.groupType === 'PUBLIC');
  if (!publicItems.length) return;
  const groupId = { in: publicItems.map((item) => BigInt(item.id)) };
  const gte = new Date(Date.now() - 30 * 86400000);
  const counts = async (model, where) => {
    const rows = await model.groupBy({ by: ['groupId'], where: { groupId, ...where }, _count: { _all: true } });
    return new Map(rows.map((row) => [String(row.groupId), row._count._all]));
  };
  const [members, posts] = await Promise.all([
    counts(db.groupMember, { status: 'ACTIVE', joinedAt: { gte } }),
    counts(db.post, { status: 'PUBLISHED', deletedAt: null, createdAt: { gte } }),
  ]);
  for (const item of publicItems) {
    item.newMembers = members.get(String(item.id)) ?? 0;
    item.recentPosts = posts.get(String(item.id)) ?? 0;
  }
}

module.exports = { activityForGroups };
