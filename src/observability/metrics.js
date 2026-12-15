const counters = new Map();
const durations = new Map();
const DURATION_BUCKETS = Object.freeze([0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]);
const rabbitmq = require('../integrations/rabbitmq');
const storageCleanupWorker = require('../services/storage-cleanup-worker');

function normalizePath(req) {
  return req.route?.path ? `${req.baseUrl || ''}${req.route.path}` : '<unmatched>';
}

function authMode(req) {
  if (req.serviceAuth) return 'service';
  if (req.auth) return 'user';
  return 'guest';
}

function middleware(req, res, next) {
  const started = process.hrtime.bigint();
  res.once('finish', () => {
    const route = normalizePath(req).replace(/"/g, '');
    const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
    const key = `${req.method}|${route}|${statusClass}|${authMode(req)}`;
    counters.set(key, (counters.get(key) ?? 0) + 1);
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    const duration = durations.get(key) ?? { count: 0, sum: 0, buckets: DURATION_BUCKETS.map(() => 0) };
    duration.count += 1;
    duration.sum += seconds;
    DURATION_BUCKETS.forEach((upperBound, index) => {
      if (seconds <= upperBound) duration.buckets[index] += 1;
    });
    durations.set(key, duration);
  });
  next();
}

function render() {
  const lines = [
    '# HELP community_http_requests_total Total HTTP requests',
    '# TYPE community_http_requests_total counter',
  ];
  for (const [key, value] of counters) {
    const [method, route, statusClass, mode] = key.split('|');
    const labels = `method="${method}",route="${route}",status_class="${statusClass}",auth_mode="${mode}"`;
    lines.push(`community_http_requests_total{${labels}} ${value}`);
  }
  lines.push(
    '# HELP community_http_request_duration_seconds HTTP request duration',
    '# TYPE community_http_request_duration_seconds histogram',
  );
  for (const [key, value] of durations) {
    const [method, route, statusClass, mode] = key.split('|');
    const labels = `method="${method}",route="${route}",status_class="${statusClass}",auth_mode="${mode}"`;
    DURATION_BUCKETS.forEach((upperBound, index) => {
      lines.push(
        `community_http_request_duration_seconds_bucket{${labels},le="${upperBound}"} ${value.buckets[index]}`,
      );
    });
    lines.push(`community_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${value.count}`);
    lines.push(`community_http_request_duration_seconds_sum{${labels}} ${value.sum}`);
    lines.push(`community_http_request_duration_seconds_count{${labels}} ${value.count}`);
  }
  return `${lines.join('\n')}\n`;
}

async function renderWithDatabase(prisma) {
  const base = render().trimEnd().split('\n');
  base.push(`community_profile_cache_size ${require('../integrations/profile-cache').size()}`);
  for (const [table, age] of Object.entries(require('../jobs/expiry').stats))
    base.push(`community_expired_oldest_seconds{table="${table}"} ${age}`);
  try {
    const [
      reports,
      support,
      posts,
      comments,
      messages,
      outbox,
      oldestOutbox,
      uploads,
      scanFailures,
      quarantine,
      cleanup,
    ] = await Promise.all([
      prisma.report.count({ where: { status: { in: ['OPEN', 'IN_REVIEW'] } } }),
      prisma.conversation.count({
        where: { conversationType: 'SUPPORT', status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_USER'] } },
      }),
      prisma.post.count({ where: { status: 'PUBLISHED' } }),
      prisma.postComment.count({ where: { status: 'PUBLISHED' } }),
      prisma.message.count({ where: { status: 'PUBLISHED' } }),
      prisma.outboxEvent.count({ where: { status: 'PENDING' } }),
      prisma.outboxEvent.aggregate({ where: { status: 'PENDING' }, _min: { createdAt: true } }),
      prisma.uploadSession.count({ where: { status: { in: ['PENDING', 'VERIFYING'] } } }),
      prisma.uploadSession.count({ where: { status: 'REJECTED', failureCode: { not: null } } }),
      prisma.storedObject.count({ where: { status: 'QUARANTINED' } }),
      prisma.storageCleanupJob.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }),
    ]);
    const bus = rabbitmq.snapshot();
    const cleanupWorker = storageCleanupWorker.snapshot();
    const outboxLag = oldestOutbox._min.createdAt
      ? Math.max(0, (Date.now() - oldestOutbox._min.createdAt.getTime()) / 1000)
      : 0;
    base.push(
      '# TYPE community_open_reports gauge',
      `community_open_reports ${reports}`,
      '# TYPE community_open_support_conversations gauge',
      `community_open_support_conversations ${support}`,
      '# TYPE community_published_posts gauge',
      `community_published_posts ${posts}`,
      '# TYPE community_published_comments gauge',
      `community_published_comments ${comments}`,
      '# TYPE community_published_messages gauge',
      `community_published_messages ${messages}`,
      '# TYPE community_outbox_pending gauge',
      `community_outbox_pending ${outbox}`,
      '# TYPE community_outbox_lag_seconds gauge',
      `community_outbox_lag_seconds ${outboxLag}`,
      '# TYPE community_upload_sessions_active gauge',
      `community_upload_sessions_active ${uploads}`,
      '# TYPE community_upload_scan_failures gauge',
      `community_upload_scan_failures ${scanFailures}`,
      '# TYPE community_storage_quarantined gauge',
      `community_storage_quarantined ${quarantine}`,
      '# TYPE community_storage_cleanup_backlog gauge',
      `community_storage_cleanup_backlog ${cleanup}`,
      '# TYPE community_storage_objects_deleted_total counter',
      `community_storage_objects_deleted_total ${cleanupWorker.deleted}`,
      '# TYPE community_upload_sessions_expired_total counter',
      `community_upload_sessions_expired_total ${cleanupWorker.expiredSessions}`,
      '# TYPE community_identity_inbox_duplicates_total counter',
      `community_identity_inbox_duplicates_total ${bus.duplicates}`,
      '# TYPE community_rabbitmq_retries_total counter',
      `community_rabbitmq_retries_total ${bus.retried}`,
      '# TYPE community_rabbitmq_dlq_total counter',
      `community_rabbitmq_dlq_total ${bus.deadLettered}`,
      '# TYPE community_rabbitmq_publish_failures_total counter',
      `community_rabbitmq_publish_failures_total ${bus.publishFailures}`,
    );
  } catch {
    base.push('# TYPE community_database_metrics_available gauge', 'community_database_metrics_available 0');
  }
  return `${base.join('\n')}\n`;
}

module.exports = { middleware, render, renderWithDatabase };
