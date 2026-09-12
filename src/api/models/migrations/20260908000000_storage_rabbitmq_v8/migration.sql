CREATE TABLE community.upload_sessions (
    id uuid PRIMARY KEY,
    owner_user_id bigint NOT NULL,
    object_key varchar(700) NOT NULL UNIQUE,
    final_object_key varchar(700) UNIQUE,
    category varchar(50) NOT NULL,
    resource_type varchar(30) NOT NULL,
    resource_id bigint NOT NULL,
    original_name varchar(255) NOT NULL,
    expected_mime_type varchar(150) NOT NULL,
    expected_size_bytes bigint NOT NULL,
    expected_checksum_sha256 char(64),
    status varchar(20) NOT NULL DEFAULT 'PENDING',
    failure_code varchar(100),
    expires_at timestamptz(6) NOT NULL,
    committed_at timestamptz(6),
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT ck_community_upload_session_status CHECK (status IN ('PENDING', 'VERIFYING', 'COMMITTED', 'REJECTED', 'EXPIRED')),
    CONSTRAINT ck_community_upload_session_size CHECK (expected_size_bytes > 0),
    CONSTRAINT ck_community_upload_session_resource CHECK (resource_id > 0)
);

CREATE INDEX idx_community_upload_sessions_owner
    ON community.upload_sessions (owner_user_id, status, expires_at);
CREATE INDEX idx_community_upload_sessions_cleanup
    ON community.upload_sessions (status, expires_at);

CREATE TABLE community.stored_objects (
    id bigserial PRIMARY KEY,
    upload_session_id uuid NOT NULL UNIQUE,
    object_key varchar(700) NOT NULL UNIQUE,
    owner_user_id bigint NOT NULL,
    category varchar(50) NOT NULL,
    resource_type varchar(30) NOT NULL,
    resource_id bigint NOT NULL,
    original_name varchar(255) NOT NULL,
    mime_type varchar(150) NOT NULL,
    size_bytes bigint NOT NULL,
    checksum_sha256 char(64) NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'AVAILABLE',
    scan_status varchar(20) NOT NULL DEFAULT 'CLEAN',
    attached_at timestamptz(6) NOT NULL DEFAULT now(),
    deleted_at timestamptz(6),
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT fk_community_stored_objects_upload_session
        FOREIGN KEY (upload_session_id) REFERENCES community.upload_sessions(id) ON DELETE RESTRICT,
    CONSTRAINT ck_community_stored_object_status CHECK (status IN ('AVAILABLE', 'DELETE_PENDING', 'DELETED', 'QUARANTINED')),
    CONSTRAINT ck_community_stored_object_scan CHECK (scan_status IN ('CLEAN', 'INFECTED', 'FAILED')),
    CONSTRAINT ck_community_stored_object_size CHECK (size_bytes > 0)
);

CREATE INDEX idx_community_stored_objects_owner
    ON community.stored_objects (owner_user_id, status, created_at);
CREATE INDEX idx_community_stored_objects_resource
    ON community.stored_objects (resource_type, resource_id, status);

ALTER TABLE community.groups
    ADD COLUMN avatar_stored_object_id bigint UNIQUE,
    ADD COLUMN cover_stored_object_id bigint UNIQUE,
    ADD CONSTRAINT fk_community_groups_avatar_object
        FOREIGN KEY (avatar_stored_object_id) REFERENCES community.stored_objects(id) ON DELETE SET NULL,
    ADD CONSTRAINT fk_community_groups_cover_object
        FOREIGN KEY (cover_stored_object_id) REFERENCES community.stored_objects(id) ON DELETE SET NULL;

ALTER TABLE community.post_attachments
    ADD COLUMN stored_object_id bigint UNIQUE,
    ADD CONSTRAINT fk_community_post_attachments_object
        FOREIGN KEY (stored_object_id) REFERENCES community.stored_objects(id) ON DELETE RESTRICT;

ALTER TABLE community.message_attachments
    ADD COLUMN stored_object_id bigint UNIQUE,
    ADD CONSTRAINT fk_community_message_attachments_object
        FOREIGN KEY (stored_object_id) REFERENCES community.stored_objects(id) ON DELETE RESTRICT;

CREATE TABLE community.storage_cleanup_jobs (
    id bigserial PRIMARY KEY,
    stored_object_id bigint NOT NULL UNIQUE,
    object_key varchar(700) NOT NULL UNIQUE,
    reason varchar(100) NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'PENDING',
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz(6) NOT NULL DEFAULT now(),
    lease_until timestamptz(6),
    last_error text,
    completed_at timestamptz(6),
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT fk_community_cleanup_jobs_object
        FOREIGN KEY (stored_object_id) REFERENCES community.stored_objects(id) ON DELETE CASCADE,
    CONSTRAINT ck_community_cleanup_job_status CHECK (status IN ('PENDING', 'PROCESSING', 'DONE')),
    CONSTRAINT ck_community_cleanup_job_attempts CHECK (attempts >= 0)
);

CREATE INDEX idx_community_cleanup_jobs_pending
    ON community.storage_cleanup_jobs (status, available_at, lease_until, id);

ALTER TABLE community.outbox_events
    ADD COLUMN event_id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN correlation_id varchar(100),
    ADD COLUMN causation_id varchar(100),
    ADD CONSTRAINT uq_community_outbox_event_id UNIQUE (event_id);

ALTER TABLE community.outbox_events DROP CONSTRAINT ck_community_outbox_status;
ALTER TABLE community.outbox_events
    ADD CONSTRAINT ck_community_outbox_status CHECK (status IN ('PENDING', 'PUBLISHING', 'PUBLISHED', 'DEAD'));

-- Pre-v8 rows used an unversioned HTTP transport and may contain payload fields that are
-- intentionally forbidden on RabbitMQ. Preserve them for audit, but never dual-publish them.
UPDATE community.outbox_events
SET status = 'DEAD',
    last_error = 'pre_v8_transport_not_replayed'
WHERE status <> 'PUBLISHED';

CREATE TRIGGER trg_community_upload_sessions_updated_at
BEFORE UPDATE ON community.upload_sessions
FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();

CREATE TRIGGER trg_community_stored_objects_updated_at
BEFORE UPDATE ON community.stored_objects
FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();

CREATE TRIGGER trg_community_storage_cleanup_jobs_updated_at
BEFORE UPDATE ON community.storage_cleanup_jobs
FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
