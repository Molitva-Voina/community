function canonicalUserPair(firstUserId, secondUserId) {
  if (firstUserId === secondUserId) return null;
  return firstUserId < secondUserId
    ? { userLowId: firstUserId, userHighId: secondUserId }
    : { userLowId: secondUserId, userHighId: firstUserId };
}

const supportTransitions = Object.freeze({
  OPEN: Object.freeze(['IN_PROGRESS']),
  IN_PROGRESS: Object.freeze(['WAITING_USER', 'RESOLVED', 'CLOSED']),
  WAITING_USER: Object.freeze(['IN_PROGRESS', 'RESOLVED', 'CLOSED']),
  RESOLVED: Object.freeze(['IN_PROGRESS', 'CLOSED']),
  CLOSED: Object.freeze(['OPEN']),
});

function canTransitionSupport(from, to) {
  return supportTransitions[from]?.includes(to) ?? false;
}

module.exports = { canonicalUserPair, supportTransitions, canTransitionSupport };
