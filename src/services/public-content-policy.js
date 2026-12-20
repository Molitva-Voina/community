const profileCache = require('../integrations/profile-cache');

const PUBLIC_GROUP_WHERE = Object.freeze({
  groupType: 'PUBLIC',
  status: 'ACTIVE',
  deletedAt: null,
});

const PUBLIC_GROUP_SELECT = Object.freeze({
  tagIds: true,
  id: true,
  name: true,
  description: true,
  groupType: true,
  timezone: true,
  allowComments: true,
  autoPrayerSchedule: true,
  churchAccountUserId: true,
  coverStoredObjectId: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      members: { where: { status: 'ACTIVE' } },
      posts: { where: { status: 'PUBLISHED', deletedAt: null } },
    },
  },
});

const PUBLIC_ATTACHMENT_SELECT = Object.freeze({
  id: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  sortOrder: true,
});

const PUBLIC_POST_SELECT = Object.freeze({
  id: true,
  groupId: true,
  authorUserId: true,
  title: true,
  body: true,
  commentsHidden: true,
  createdAt: true,
  updatedAt: true,
  editedAt: true,
  attachments: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: PUBLIC_ATTACHMENT_SELECT,
  },
  _count: {
    select: {
      comments: { where: { status: 'PUBLISHED', deletedAt: null } },
      likes: true,
    },
  },
  group: { select: { id: true, name: true, allowComments: true } },
});

const PUBLIC_COMMENT_SELECT = Object.freeze({
  id: true,
  postId: true,
  authorUserId: true,
  body: true,
  createdAt: true,
  updatedAt: true,
  editedAt: true,
});

function isActiveAuth(auth) {
  return auth?.accountStatus === 'ACTIVE';
}

function groupVisibilityWhere(auth) {
  if (!isActiveAuth(auth)) return PUBLIC_GROUP_WHERE;
  if (auth.permissions?.has('community.groups.read') || auth.permissions?.has('*')) return {};
  return {
    OR: [
      PUBLIC_GROUP_WHERE,
      { status: 'ACTIVE', deletedAt: null, members: { some: { userId: auth.actorUserId, status: 'ACTIVE' } } },
    ],
  };
}

function publicPostWhere(auth) {
  return {
    status: 'PUBLISHED',
    deletedAt: null,
    group: groupVisibilityWhere(auth),
  };
}

function publicCommentWhere(postId, auth) {
  return {
    postId,
    status: 'PUBLISHED',
    deletedAt: null,
    post: publicPostWhere(auth),
  };
}

function mapGroup(row, membership = undefined) {
  const value = {
    id: row.id,
    name: row.name,
    tagIds: row.tagIds ?? [],
    description: row.description ?? null,
    groupType: row.groupType,
    timezone: row.timezone ?? null,
    allowComments: row.allowComments !== false,
    autoPrayerSchedule: row.autoPrayerSchedule === true,
    isChurchCommunity: row.churchAccountUserId != null,
    avatarUrl: null,
    coverUrl: null,
    hasCover: row.coverStoredObjectId != null,
    memberCount: row._count?.members ?? 0,
    postCount: row._count?.posts ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (membership !== undefined) value.membership = membership;
  return value;
}

function neutralProfile(userId) {
  return { id: String(userId), displayName: 'Пользователь', avatarUrl: null };
}

function profileMap(profiles) {
  return new Map(
    profiles.map((profile) => [
      String(profile.id),
      {
        id: String(profile.id),
        displayName: profile.displayName || 'Пользователь',
        avatarUrl: profile.avatarUrl ?? null,
      },
    ]),
  );
}

async function loadProfileMap(userIds) {
  return profileMap(await profileCache.getMany(userIds));
}

function mapAttachment(row) {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sortOrder: row.sortOrder,
    url: null,
  };
}

function mapPost(row, profiles = new Map(), likedByMe = false) {
  return {
    id: row.id,
    group: { id: row.group.id, name: row.group.name, avatarUrl: null },
    author: profiles.get(String(row.authorUserId)) ?? neutralProfile(row.authorUserId),
    title: row.title,
    body: row.body,
    commentsHidden: row.commentsHidden === true,
    commentsAllowed: row.group.allowComments !== false && row.commentsHidden !== true,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    editedAt: row.editedAt ?? null,
    commentCount: row.commentsHidden ? 0 : (row._count?.comments ?? 0),
    likeCount: row._count?.likes ?? 0,
    likedByMe,
    attachments: (row.attachments ?? []).map(mapAttachment),
  };
}

function mapComment(row, profiles = new Map()) {
  return {
    id: row.id,
    postId: row.postId,
    author: profiles.get(String(row.authorUserId)) ?? neutralProfile(row.authorUserId),
    body: row.body,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    editedAt: row.editedAt ?? null,
  };
}

function mapMember(row, profiles = new Map()) {
  return {
    user: profiles.get(String(row.userId)) ?? neutralProfile(row.userId),
    role: row.role,
    canPublish: row.canPublish === true,
    canCreatePrayer: row.canCreatePrayer === true,
    canManageSettings: row.canManageSettings === true,
    canEditSchedule: row.canEditSchedule === true,
    canFulfillPrayerRequests: row.canFulfillPrayerRequests === true,
  };
}

module.exports = {
  PUBLIC_GROUP_WHERE,
  PUBLIC_GROUP_SELECT,
  PUBLIC_POST_SELECT,
  PUBLIC_COMMENT_SELECT,
  isActiveAuth,
  groupVisibilityWhere,
  publicPostWhere,
  publicCommentWhere,
  mapGroup,
  mapPost,
  mapComment,
  mapMember,
  neutralProfile,
  loadProfileMap,
};
