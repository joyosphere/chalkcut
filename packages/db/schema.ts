import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const gyms = pgTable('gyms', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  slug: text('slug').notNull().unique(),
});

export const tapGrants = pgTable('tap_grants', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  tokenHash: text('token_hash').notNull().unique(),
}, table => [
  check('tap_grants_uuidv7_check', sql`uuid_extract_version(${table.id}) IS NOT DISTINCT FROM 7`),
  check('tap_grants_digest_check', sql`${table.tokenHash} COLLATE "C" ~ '^[0-9a-f]{64}$'`),
]);

// Issuance reserves a marker, not a member. Only a later scan can create a claim.
export const issuedStickerLabels = pgTable('issued_sticker_labels', {
  requestId: uuid('request_id').primaryKey(),
  gymId: integer('gym_id').notNull().references(() => gyms.id),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  issuedOn: date('issued_on').notNull().generatedAlwaysAs(sql`("issued_at" AT TIME ZONE 'Asia/Seoul')::date`),
  markerId: integer('marker_id').notNull(),
  qrCode: text('qr_code').notNull().unique(),
}, table => [
  unique().on(table.gymId, table.issuedOn, table.markerId),
  check('issued_sticker_labels_time_check', sql`isfinite(${table.issuedAt})`),
  check('issued_sticker_labels_marker_check', sql`${table.markerId} BETWEEN 0 AND 49`),
  check('issued_sticker_labels_qr_check', sql`${table.qrCode} COLLATE "C" ~ '^[0-9a-f]{32}$'`),
]);

export const claims = pgTable('sticker_claims', {
  gymId: integer('gym_id').notNull().references(() => gyms.id),
  registeredOn: date('registered_on').notNull(),
  registeredAt: timestamp('registered_at', { withTimezone: true }).defaultNow(),
  code: text('code').notNull(),
  owner: text('owner').notNull(),
  // Verified member of a new registration. Legacy owner strings are never copied here.
  ownerUserId: uuid('owner_user_id').references(() => users.id),
}, table => [unique().on(table.gymId, table.registeredOn, table.code)]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authIdentities = pgTable('auth_identities', {
  issuer: text('issuer').notNull(),
  subject: text('subject').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [unique().on(table.issuer, table.subject)]);

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').notNull().unique(),
  userId: uuid('user_id').notNull().references(() => users.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, table => [unique().on(table.tokenHash, table.userId)]);

export const deviceSessions = pgTable('device_sessions', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  userId: uuid('user_id').notNull().references(() => users.id),
  credentialHash: text('credential_hash').notNull().unique(),
  authenticatedAt: timestamp('authenticated_at', { withTimezone: true }).notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  pendingCredentialHash: text('pending_credential_hash'),
  pendingTokenHash: text('pending_token_hash'),
  rotationNonce: text('rotation_nonce'),
}, table => [
  unique().on(table.id, table.userId),
  uniqueIndex('device_sessions_pending_credential_unique').on(table.pendingCredentialHash)
    .where(sql`${table.pendingCredentialHash} IS NOT NULL`),
  uniqueIndex('device_sessions_pending_token_unique').on(table.pendingTokenHash)
    .where(sql`${table.pendingTokenHash} IS NOT NULL`),
  // PostgreSQL row tests require every field to be null or every field to be present.
  check('device_sessions_rotation_check', sql`
    ROW(${table.pendingCredentialHash}, ${table.pendingTokenHash}, ${table.rotationNonce}) IS NULL OR (
      ROW(${table.pendingCredentialHash}, ${table.pendingTokenHash}, ${table.rotationNonce}) IS NOT NULL
      AND ${table.pendingCredentialHash} COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND ${table.pendingTokenHash} COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND ${table.rotationNonce} COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND ${table.pendingCredentialHash} <> ${table.credentialHash}
      AND ${table.pendingTokenHash} <> ${table.credentialHash}
      AND ${table.pendingTokenHash} <> ${table.pendingCredentialHash})`),
  check('device_sessions_uuidv7_check', sql`uuid_extract_version(${table.id}) IS NOT DISTINCT FROM 7`),
  check('device_sessions_credential_check', sql`${table.credentialHash} COLLATE "C" ~ '^[0-9a-f]{64}$'`),
  check('device_sessions_activity_check', sql`isfinite(${table.authenticatedAt}) AND isfinite(${table.lastUsedAt})
    AND ${table.lastUsedAt} >= ${table.authenticatedAt}`),
  check('device_sessions_revocation_check', sql`${table.revokedAt} IS NULL OR
    (isfinite(${table.revokedAt}) AND ${table.revokedAt} >= ${table.lastUsedAt})`),
]);

// Both foreign keys include the same member so a short session cannot cross accounts.
export const deviceSessionLinks = pgTable('device_session_links', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull(),
  deviceSessionId: uuid('device_session_id').notNull(),
}, table => [
  foreignKey({
    name: 'device_session_links_session_fk',
    columns: [table.tokenHash, table.userId],
    foreignColumns: [sessions.tokenHash, sessions.userId],
  }),
  foreignKey({
    name: 'device_session_links_device_fk',
    columns: [table.deviceSessionId, table.userId],
    foreignColumns: [deviceSessions.id, deviceSessions.userId],
  }),
]);

export const loginAttempts = pgTable('login_attempts', {
  cookieHash: text('cookie_hash').primaryKey(),
  state: text('state').notNull(),
  nonce: text('nonce').notNull(),
  verifier: text('verifier').notNull(),
  destination: text('destination').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [
  check('login_attempts_cookie_hash_check', sql`${table.cookieHash} COLLATE "C" ~ '^[0-9a-f]{64}$'`),
  check('login_attempts_state_check', sql`${table.state} ~ '\\S'`),
  check('login_attempts_nonce_check', sql`${table.nonce} ~ '\\S'`),
  check('login_attempts_verifier_check', sql`${table.verifier} ~ '\\S'`),
  check('login_attempts_destination_check', sql`${table.destination} COLLATE "C" IN ('checkin', 'clips', 'home', 'poster', 'onsite')`),
  check('login_attempts_expiry_check', sql`isfinite(${table.expiresAt})`),
]);

// One row per engine clip ID, holding what ClipUploads keeps in memory. No code reads or writes it yet.
export const clips = pgTable('clips', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id),
  gymId: integer('gym_id').references(() => gyms.id),
  stickerCode: text('sticker_code'),
  capturedAt: timestamp('captured_at', { withTimezone: true }),
  // One per ClipUploads quarantine cause; a blocked clip is never shown again.
  blockedReason: text('blocked_reason'),
}, table => [
  index('clips_user_id_captured_at_index').on(table.userId, table.capturedAt),
  check('clips_id_check', sql`${table.id} ~ '\\S'`),
  check('clips_blocked_reason_check', sql`${table.blockedReason}
    IN ('invalid_evidence', 'key_conflict', 'unattributed', 'evidence_mismatch')`),
  check('clips_attributed_check', sql`${table.blockedReason} IS NOT NULL OR (${table.userId} IS NOT NULL
    AND ${table.gymId} IS NOT NULL AND ${table.stickerCode} IS NOT NULL AND ${table.capturedAt} IS NOT NULL)`),
]);

// A mismatched key stays with its clip. A NULL part reserves it without replacing the thumbnail or original.
export const clipObjects = pgTable('clip_objects', {
  key: text('key').primaryKey(),
  clipId: text('clip_id').notNull().references(() => clips.id),
  part: text('part'),
  // The original's first confirmation starts the 7-day retention; an unreadable time is stored as '-infinity'.
  storedAt: timestamp('stored_at', { withTimezone: true }).notNull(),
}, table => [
  unique().on(table.clipId, table.part),
  check('clip_objects_key_check', sql`${table.key} ~ '\\S'`),
  check('clip_objects_part_check', sql`${table.part} IN ('thumbnail', 'original')`),
]);

// 0010 adds the rotation-aware exclusion constraint and history trigger in SQL.
export const stickerIssuances = pgTable('sticker_issuances', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  tapGrantId: uuid('tap_grant_id').notNull().unique().references(() => tapGrants.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  gymId: integer('gym_id').notNull().references(() => gyms.id),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  issuedOn: date('issued_on').notNull().generatedAlwaysAs(sql`("issued_at" AT TIME ZONE 'Asia/Seoul')::date`),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  dictionaryVersion: text('dictionary_version').notNull(),
  markerBits: text('marker_bits').notNull(),
}, table => [
  uniqueIndex('sticker_issuances_current').on(table.gymId, table.issuedOn, table.userId)
    .where(sql`${table.endedAt} IS NULL`),
  check('sticker_issuances_uuidv7_check', sql`uuid_extract_version(${table.id}) IS NOT DISTINCT FROM 7`),
  check('sticker_issuances_dictionary_check', sql`${table.dictionaryVersion} ~ '\\S'`),
  check('sticker_issuances_grid_check', sql`${table.markerBits} COLLATE "C" ~ '^[01]+$' AND
    sqrt(length(${table.markerBits})) = floor(sqrt(length(${table.markerBits})))`),
  check('sticker_issuances_time_check', sql`isfinite(${table.issuedAt}) AND (${table.endedAt} IS NULL OR
    (isfinite(${table.endedAt}) AND ${table.endedAt} >= ${table.issuedAt}))`),
]);

// 0011 reserves the same key on issuance and reprint inserts, including issuances without a job.
export const printGrantUses = pgTable('print_grant_uses', {
  tapGrantId: uuid('tap_grant_id').primaryKey().references(() => tapGrants.id),
});

export const printJobs = pgTable('print_jobs', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  issuanceId: uuid('issuance_id').notNull().references(() => stickerIssuances.id),
  reprintGrantId: uuid('reprint_grant_id').references(() => tapGrants.id),
  requestedAt: timestamp('requested_at', { withTimezone: true }),
}, table => [
  uniqueIndex('print_jobs_issuance_id_unique').on(table.issuanceId).where(sql`${table.reprintGrantId} IS NULL`),
  check('print_jobs_uuidv7_check', sql`uuid_extract_version(${table.id}) IS NOT DISTINCT FROM 7`),
]);
