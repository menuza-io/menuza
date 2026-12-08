/**
 * Control-plane SQLite schema for Drizzle.
 *
 * DATETIME columns use millisecond timestamps and BOOLEAN columns use 0/1
 * integers. Schema changes: `drizzle-kit generate`, then `tsx src/migrate.ts`.
 */
import { createId } from '@paralleldrive/cuid2'
import { sql } from 'drizzle-orm'
import {
	blob,
	foreignKey,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from 'drizzle-orm/sqlite-core'

export const Note = sqliteTable(
	'Note',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		title: text().notNull(),
		content: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		ownerId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [
		index('Note_ownerId_updatedAt_idx').on(table.ownerId, table.updatedAt),
		index('Note_ownerId_idx').on(table.ownerId),
	],
)

export const NoteImage = sqliteTable(
	'NoteImage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		altText: text(),
		objectKey: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		noteId: text()
			.notNull()
			.references(() => Note.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [index('NoteImage_noteId_idx').on(table.noteId)],
)

export const UserImage = sqliteTable(
	'UserImage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		altText: text(),
		objectKey: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [uniqueIndex('UserImage_userId_key').on(table.userId)],
)

export const Password = sqliteTable(
	'Password',
	{
		hash: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [uniqueIndex('Password_userId_key').on(table.userId)],
)

export const Session = sqliteTable(
	'Session',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		expirationDate: integer({ mode: 'timestamp_ms' }).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		ipAddress: text(),
		userAgent: text(),
	},
	(table) => [index('Session_userId_idx').on(table.userId)],
)

export const Role = sqliteTable(
	'Role',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		name: text().notNull(),
		description: text().default('').notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [uniqueIndex('Role_name_key').on(table.name)],
)

export const Verification = sqliteTable(
	'Verification',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		type: text().notNull(),
		target: text().notNull(),
		secret: text().notNull(),
		algorithm: text().notNull(),
		digits: integer().notNull(),
		period: integer().notNull(),
		charSet: text().notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }),
	},
	(table) => [
		uniqueIndex('Verification_target_type_key').on(table.target, table.type),
	],
)

export const Connection = sqliteTable(
	'Connection',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		providerName: text().notNull(),
		providerId: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [
		uniqueIndex('Connection_providerName_providerId_key').on(
			table.providerName,
			table.providerId,
		),
	],
)

export const Passkey = sqliteTable(
	'Passkey',
	{
		id: text().primaryKey().notNull(),
		aaguid: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		publicKey: blob({ mode: 'buffer' }).notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		webauthnUserId: text().notNull(),
		counter: integer().notNull(),
		deviceType: text().notNull(),
		backedUp: integer({ mode: 'boolean' }).notNull(),
		transports: text(),
	},
	(table) => [index('Passkey_userId_idx').on(table.userId)],
)

export const _PermissionToRole = sqliteTable(
	'_PermissionToRole',
	{
		A: text()
			.notNull()
			.references(() => Permission.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		B: text()
			.notNull()
			.references(() => Role.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [
		index('_PermissionToRole_B_index').on(table.B),
		uniqueIndex('_PermissionToRole_AB_unique').on(table.A, table.B),
	],
)

export const _RoleToUser = sqliteTable(
	'_RoleToUser',
	{
		A: text()
			.notNull()
			.references(() => Role.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		B: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [
		index('_RoleToUser_B_index').on(table.B),
		uniqueIndex('_RoleToUser_AB_unique').on(table.A, table.B),
	],
)

export const OrganizationImage = sqliteTable(
	'OrganizationImage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		altText: text(),
		objectKey: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [
		uniqueIndex('OrganizationImage_organizationId_key').on(
			table.organizationId,
		),
	],
)

export const UtmSource = sqliteTable(
	'UtmSource',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		source: text(),
		medium: text(),
		campaign: text(),
		term: text(),
		content: text(),
		referrer: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [uniqueIndex('UtmSource_userId_key').on(table.userId)],
)

export const Integration = sqliteTable(
	'Integration',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		providerName: text().notNull(),
		providerType: text().notNull(),
		accessToken: text(),
		refreshToken: text(),
		tokenExpiresAt: integer({ mode: 'timestamp_ms' }),
		config: text().notNull(),
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		lastSyncAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('Integration_organizationId_providerName_key').on(
			table.organizationId,
			table.providerName,
		),
		index('Integration_organizationId_idx').on(table.organizationId),
	],
)

export const NoteIntegrationConnection = sqliteTable(
	'NoteIntegrationConnection',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		integrationId: text()
			.notNull()
			.references(() => Integration.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		externalId: text().notNull(),
		config: text().notNull(),
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		lastPostedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex(
			'NoteIntegrationConnection_noteId_integrationId_externalId_key',
		).on(table.noteId, table.integrationId, table.externalId),
		index('NoteIntegrationConnection_integrationId_idx').on(
			table.integrationId,
		),
		index('NoteIntegrationConnection_noteId_idx').on(table.noteId),
	],
)

export const IntegrationLog = sqliteTable(
	'IntegrationLog',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		integrationId: text()
			.notNull()
			.references(() => Integration.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		action: text().notNull(),
		status: text().notNull(),
		requestData: text(),
		responseData: text(),
		errorMessage: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('IntegrationLog_createdAt_idx').on(table.createdAt),
		index('IntegrationLog_integrationId_idx').on(table.integrationId),
	],
)

export const NoteAccess = sqliteTable(
	'NoteAccess',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('NoteAccess_noteId_userId_key').on(table.noteId, table.userId),
		index('NoteAccess_userId_idx').on(table.userId),
		index('NoteAccess_noteId_idx').on(table.noteId),
	],
)

export const NoteComment = sqliteTable(
	'NoteComment',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		content: text().notNull(),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		parentId: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('NoteComment_noteId_createdAt_idx').on(table.noteId, table.createdAt),
		index('NoteComment_parentId_idx').on(table.parentId),
		index('NoteComment_userId_idx').on(table.userId),
		index('NoteComment_noteId_idx').on(table.noteId),
		foreignKey(() => ({
			columns: [table.parentId],
			foreignColumns: [table.id],
			name: 'NoteComment_parentId_NoteComment_id_fk',
		}))
			.onUpdate('cascade')
			.onDelete('cascade'),
	],
)

export const NoteActivityLog = sqliteTable(
	'NoteActivityLog',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		action: text().notNull(),
		metadata: text(),
		targetUserId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		integrationId: text().references(() => Integration.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		commentId: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('NoteActivityLog_action_idx').on(table.action),
		index('NoteActivityLog_noteId_createdAt_idx').on(
			table.noteId,
			table.createdAt,
		),
		index('NoteActivityLog_userId_idx').on(table.userId),
		index('NoteActivityLog_noteId_idx').on(table.noteId),
	],
)

export const NoteCommentImage = sqliteTable(
	'NoteCommentImage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		altText: text(),
		objectKey: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		commentId: text()
			.notNull()
			.references(() => NoteComment.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [index('NoteCommentImage_commentId_idx').on(table.commentId)],
)

export const OnboardingStep = sqliteTable(
	'OnboardingStep',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		key: text().notNull(),
		title: text().notNull(),
		description: text().notNull(),
		icon: text(),
		actionConfig: text(),
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		sortOrder: integer().default(0).notNull(),
		autoDetect: integer({ mode: 'boolean' }).default(false).notNull(),
		detectConfig: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('OnboardingStep_isActive_sortOrder_idx').on(
			table.isActive,
			table.sortOrder,
		),
		uniqueIndex('OnboardingStep_key_key').on(table.key),
	],
)

export const OnboardingStepProgress = sqliteTable(
	'OnboardingStepProgress',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		stepId: text()
			.notNull()
			.references(() => OnboardingStep.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		isCompleted: integer({ mode: 'boolean' }).default(false).notNull(),
		completedAt: integer({ mode: 'timestamp_ms' }),
		metadata: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OnboardingStepProgress_userId_organizationId_stepId_key').on(
			table.userId,
			table.organizationId,
			table.stepId,
		),
		index('OnboardingStepProgress_stepId_idx').on(table.stepId),
		index('OnboardingStepProgress_userId_organizationId_idx').on(
			table.userId,
			table.organizationId,
		),
	],
)

export const OnboardingProgress = sqliteTable(
	'OnboardingProgress',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		totalSteps: integer().default(0).notNull(),
		completedCount: integer().default(0).notNull(),
		isCompleted: integer({ mode: 'boolean' }).default(false).notNull(),
		completedAt: integer({ mode: 'timestamp_ms' }),
		isVisible: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OnboardingProgress_userId_organizationId_key').on(
			table.userId,
			table.organizationId,
		),
		index('OnboardingProgress_organizationId_idx').on(table.organizationId),
		index('OnboardingProgress_userId_idx').on(table.userId),
	],
)

export const OrganizationNoteFavorite = sqliteTable(
	'OrganizationNoteFavorite',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationNoteFavorite_userId_noteId_key').on(
			table.userId,
			table.noteId,
		),
		index('OrganizationNoteFavorite_noteId_idx').on(table.noteId),
		index('OrganizationNoteFavorite_userId_idx').on(table.userId),
	],
)

export const User = sqliteTable(
	'User',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		email: text().notNull(),
		username: text().notNull(),
		name: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		isBanned: integer({ mode: 'boolean' }).default(false).notNull(),
		banReason: text(),
		banExpiresAt: integer({ mode: 'timestamp_ms' }),
		bannedAt: integer({ mode: 'timestamp_ms' }),
		bannedById: text(),
	},
	(table) => [
		uniqueIndex('User_username_key').on(table.username),
		uniqueIndex('User_email_key').on(table.email),
		foreignKey(() => ({
			columns: [table.bannedById],
			foreignColumns: [table.id],
			name: 'User_bannedById_User_id_fk',
		}))
			.onUpdate('cascade')
			.onDelete('set null'),
	],
)

export const OrganizationNoteUpload = sqliteTable(
	'OrganizationNoteUpload',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		type: text().notNull(),
		altText: text(),
		objectKey: text().notNull(),
		thumbnailKey: text(),
		duration: integer(),
		fileSize: integer(),
		mimeType: text(),
		status: text().default('completed').notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		noteId: text()
			.notNull()
			.references(() => OrganizationNote.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [
		index('OrganizationNoteUpload_noteId_type_idx').on(
			table.noteId,
			table.type,
		),
		index('OrganizationNoteUpload_status_idx').on(table.status),
		index('OrganizationNoteUpload_type_idx').on(table.type),
		index('OrganizationNoteUpload_noteId_idx').on(table.noteId),
	],
)

export const Feedback = sqliteTable(
	'Feedback',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		message: text().notNull(),
		type: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		/** `feedback`, `support` or `problem`. */
		kind: text().default('feedback').notNull(),
		/** `open`, `waiting_on_you` or `closed` (requests only). */
		status: text().default('open').notNull(),
		subject: text(),
		/** JSON, allowlisted keys only. */
		context: text(),
		/** The reference id (trace id) of the error the member came from. */
		errorId: text(),
		/** Object key of the one optional screenshot. */
		screenshotKey: text(),
		/** The platform contact the request was routed to. */
		assigneeId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		lastMessageAt: integer({ mode: 'timestamp_ms' }),
		/** `member` or `support`: who wrote last. */
		lastMessageSide: text(),
		/** When the member last read the thread; null: never. */
		memberReadAt: integer({ mode: 'timestamp_ms' }),
		/** When support last read the thread; null: never. */
		supportReadAt: integer({ mode: 'timestamp_ms' }),
		closedAt: integer({ mode: 'timestamp_ms' }),
		closedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
	},
	(table) => [
		index('Feedback_organizationId_idx').on(table.organizationId),
		index('Feedback_userId_idx').on(table.userId),
		index('Feedback_organizationId_kind_status_idx').on(
			table.organizationId,
			table.kind,
			table.status,
		),
		index('Feedback_assigneeId_status_idx').on(table.assigneeId, table.status),
		index('Feedback_kind_status_lastMessageAt_idx').on(
			table.kind,
			table.status,
			table.lastMessageAt,
		),
	],
)

/** A reply in a support request's thread. */
export const FeedbackMessage = sqliteTable(
	'FeedbackMessage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		feedbackId: text()
			.notNull()
			.references(() => Feedback.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		/** `member` or `support`. */
		side: text().notNull(),
		authorId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		body: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('FeedbackMessage_feedbackId_createdAt_idx').on(
			table.feedbackId,
			table.createdAt,
		),
	],
)

/**
 * Which team member looks after an organization, by role and scope.
 */
export const OrganizationAssignment = sqliteTable(
	'OrganizationAssignment',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		adminUserId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		/** `launch_specialist`, `account_manager` or `support`. */
		role: text().notNull(),
		/** Optional scope location, or null for all. */
		locationId: text(),
		scopeKey: text().default('all').notNull(),
		startedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		endedAt: integer({ mode: 'timestamp_ms' }),
		assignedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		endedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
	},
	(table) => [
		uniqueIndex('OrganizationAssignment_open_key')
			.on(table.organizationId, table.role, table.scopeKey)
			.where(sql`${table.endedAt} IS NULL`),
		index('OrganizationAssignment_adminUserId_endedAt_idx').on(
			table.adminUserId,
			table.endedAt,
		),
		index('OrganizationAssignment_organizationId_startedAt_idx').on(
			table.organizationId,
			table.startedAt,
		),
	],
)

/**
 * One account event of an organization for the Admin Timeline.
 */
export const OrganizationEvent = sqliteTable(
	'OrganizationEvent',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		locationId: text(),
		kind: text().notNull(),
		payload: text().default('{}').notNull(),
		/** Makes a retried webhook write once. */
		dedupeKey: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('OrganizationEvent_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('OrganizationEvent_organizationId_kind_createdAt_idx').on(
			table.organizationId,
			table.kind,
			table.createdAt,
		),
		uniqueIndex('OrganizationEvent_organizationId_dedupeKey_key')
			.on(table.organizationId, table.dedupeKey)
			.where(sql`${table.dedupeKey} IS NOT NULL`),
	],
)

/**
 * A module the organization itself switched on or off (#127). Admin overrides
 * stay in `ConfigFlag`; this is the organization's own switch, which only
 * counts while the plan includes the module. `module` is a flag key of
 * `@repo/common/modules` (a master or a boolean sub-feature).
 * `readOnlyUntil` is set when the plan stops including an enabled module: it
 * stays readable until then (30 days), then the daily job switches it off.
 * Data is never deleted by any of this.
 */
export const OrganizationModule = sqliteTable(
	'OrganizationModule',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		module: text().notNull(),
		enabled: integer({ mode: 'boolean' }).default(false).notNull(),
		enabledBy: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		enabledAt: integer({ mode: 'timestamp_ms' }),
		readOnlyUntil: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationModule_organizationId_module_key').on(
			table.organizationId,
			table.module,
		),
		index('OrganizationModule_readOnlyUntil_idx').on(table.readOnlyUntil),
	],
)

/**
 * Markers on a feature flag (#322, #323): whether the flag is offered in Labs
 * (and to whom) and whether an unavailable feature shows a "tell me when it is
 * ready" page. A flag has no row until Admin marks it; unmarked flags are
 * invisible to operators. Descriptions are product copy, never customer data.
 */
export const FeatureDefinition = sqliteTable('FeatureDefinition', {
	/** The flag key. */
	key: text().primaryKey().notNull(),
	title: text().notNull(),
	/** What it does, one sentence. */
	description: text().default('').notNull(),
	/** Labs: what is unfinished. */
	unfinished: text().default('').notNull(),
	labs: integer({ mode: 'boolean' }).default(false).notNull(),
	/** `organization` (owner or admin switches it) or `member` (interface only). */
	labsScope: text().default('organization').notNull(),
	/** JSON arrays of plan slugs and data regions; null means everyone. */
	labsPlans: text(),
	labsRegions: text(),
	feedbackUrl: text(),
	/**
	 * Where the preview appears in the App, relative to the organization (for
	 * example `staff/schedule`): pages under it show the Preview badge and the
	 * feedback link.
	 */
	labsPath: text(),
	labsWithdrawnAt: integer({ mode: 'timestamp_ms' }),
	labsWithdrawnNotice: text(),
	announced: integer({ mode: 'boolean' }).default(false).notNull(),
	/** Why it is not open: `region`, `rollout` or `plan`. */
	announcedReason: text().default('rollout').notNull(),
	/** JSON array of data regions the page shows in; null means every region. */
	announcedRegions: text(),
	/** Module key (`@repo/common/modules`) when the plan is the reason. */
	moduleKey: text(),
	/** The branded preview shown on the request page (`PREVIEW_KINDS`). */
	previewKind: text(),
	createdAt: integer({ mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.notNull(),
	updatedAt: integer({ mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.$onUpdate(() => new Date())
		.notNull(),
})

/**
 * "Tell me when it's ready" (#323): one row per organization per feature. It
 * grants nothing. Counts exclude organizations flagged `account.test`.
 */
export const FeatureRequest = sqliteTable(
	'FeatureRequest',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		featureKey: text().notNull(),
		userId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		notifiedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('FeatureRequest_organizationId_featureKey_key').on(
			table.organizationId,
			table.featureKey,
		),
		index('FeatureRequest_featureKey_idx').on(table.featureKey),
	],
)

/**
 * A Labs preview an organization (or one member, for interface-only previews)
 * turned on (#322). The flag itself is mirrored into `ConfigFlag` so every
 * reader keeps using `getFeatureFlag`; this row is who opted in, for the
 * adoption view and the audit trail. `userId` null is organization wide.
 */
export const LabsOptIn = sqliteTable(
	'LabsOptIn',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text().references(() => User.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		flagKey: text().notNull(),
		enabled: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('LabsOptIn_scope_key').on(
			table.organizationId,
			table.flagKey,
			sql`coalesce(${table.userId}, '')`,
		),
		index('LabsOptIn_flagKey_idx').on(table.flagKey),
	],
)

/** Support's own note on an organization, which can be pinned to the Timeline. Admin only. */
export const SupportNote = sqliteTable(
	'SupportNote',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		authorId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		body: text().notNull(),
		pinned: integer({ mode: 'boolean' }).default(false).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SupportNote_organizationId_pinned_createdAt_idx').on(
			table.organizationId,
			table.pinned,
			table.createdAt,
		),
	],
)

/**
 * One sign-in code that was sent to an operator or to a contact of theirs.
 */
export const SignInCodeDelivery = sqliteTable(
	'SignInCodeDelivery',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text().references(() => User.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		purpose: text().notNull(),
		channel: text().notNull(),
		destinationHash: text().notNull(),
		destinationHint: text().notNull(),
		provider: text().notNull(),
		providerMessageId: text(),
		status: text().default('sent').notNull(),
		failureReason: text(),
		lineType: text(),
		carrier: text(),
		numberValid: integer({ mode: 'boolean' }),
		lookedUpAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		statusAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [
		index('SignInCodeDelivery_userId_createdAt_idx').on(
			table.userId,
			table.createdAt,
		),
		index('SignInCodeDelivery_destinationHash_createdAt_idx').on(
			table.destinationHash,
			table.createdAt,
		),
		index('SignInCodeDelivery_expiresAt_idx').on(table.expiresAt),
		uniqueIndex('SignInCodeDelivery_provider_message_key')
			.on(table.provider, table.providerMessageId)
			.where(sql`${table.providerMessageId} IS NOT NULL`),
	],
)

/**
 * Caller verification: support asks, the signed-in operator reads a 6-digit
 * code out of the App, the agent types it.
 */
export const SupportVerification = sqliteTable(
	'SupportVerification',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		agentId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		codeHash: text(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		attempts: integer().default(0).notNull(),
		lockedUntil: integer({ mode: 'timestamp_ms' }),
		verifiedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SupportVerification_userId_createdAt_idx').on(
			table.userId,
			table.createdAt,
		),
		index('SupportVerification_agentId_userId_verifiedAt_idx').on(
			table.agentId,
			table.userId,
			table.verifiedAt,
		),
	],
)

export const IpAddress = sqliteTable(
	'IpAddress',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		ip: text().notNull(),
		country: text(),
		region: text(),
		city: text(),
		isBlacklisted: integer({ mode: 'boolean' }).default(false).notNull(),
		blacklistReason: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		blacklistedAt: integer({ mode: 'timestamp_ms' }),
		blacklistedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		requestCount: integer().default(0).notNull(),
		lastRequestAt: integer({ mode: 'timestamp_ms' }),
		lastUserAgent: text(),
		suspiciousScore: integer().default(0).notNull(),
	},
	(table) => [
		index('IpAddress_suspiciousScore_idx').on(table.suspiciousScore),
		index('IpAddress_isBlacklisted_idx').on(table.isBlacklisted),
		index('IpAddress_ip_idx').on(table.ip),
		uniqueIndex('IpAddress_ip_key').on(table.ip),
	],
)

export const IpAddressUser = sqliteTable(
	'IpAddressUser',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		ipAddressId: text()
			.notNull()
			.references(() => IpAddress.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		firstSeenAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastSeenAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		requestCount: integer().default(1).notNull(),
	},
	(table) => [
		uniqueIndex('IpAddressUser_userId_ipAddressId_key').on(
			table.userId,
			table.ipAddressId,
		),
		index('IpAddressUser_ipAddressId_idx').on(table.ipAddressId),
		index('IpAddressUser_userId_idx').on(table.userId),
	],
)

export const OrganizationS3Config = sqliteTable(
	'OrganizationS3Config',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		isEnabled: integer({ mode: 'boolean' }).default(false).notNull(),
		endpoint: text().notNull(),
		bucketName: text().notNull(),
		accessKeyId: text().notNull(),
		secretAccessKey: text().notNull(),
		region: text().notNull(),
		previousEndpoint: text(),
		previousBucketName: text(),
		previousAccessKeyId: text(),
		previousSecretAccessKey: text(),
		previousRegion: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [
		uniqueIndex('OrganizationS3Config_organizationId_key').on(
			table.organizationId,
		),
	],
)

export const StorageMigration = sqliteTable(
	'StorageMigration',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		status: text().notNull().default('pending'),
		sourceType: text().notNull(),
		sourceEndpoint: text(),
		sourceBucketName: text(),
		sourceAccessKeyId: text(),
		sourceSecretAccessKey: text(),
		sourceRegion: text(),
		destType: text().notNull(),
		destEndpoint: text(),
		destBucketName: text(),
		destAccessKeyId: text(),
		destSecretAccessKey: text(),
		destRegion: text(),
		totalObjects: integer().notNull().default(0),
		processedObjects: integer().notNull().default(0),
		failedObjects: integer().notNull().default(0),
		cursor: integer().notNull().default(0),
		workflowInstanceId: text(),
		lastError: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		completedAt: integer({ mode: 'timestamp_ms' }),
	},
	(table) => [
		index('StorageMigration_organizationId_status_idx').on(
			table.organizationId,
			table.status,
		),
		index('StorageMigration_organizationId_idx').on(table.organizationId),
	],
)

/**
 * The objects a storage migration moves, listed once when it starts. Batches
 * take the next pending items, so media added or removed while it runs never
 * shifts which object is next.
 */
export const StorageMigrationItem = sqliteTable(
	'StorageMigrationItem',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		migrationId: text()
			.notNull()
			.references(() => StorageMigration.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		objectKey: text().notNull(),
		contentType: text().notNull(),
		/** 'pending' | 'done' | 'failed' */
		status: text().notNull().default('pending'),
		attempts: integer().notNull().default(0),
		lastError: text(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('StorageMigrationItem_migrationId_objectKey_key').on(
			table.migrationId,
			table.objectKey,
		),
		index('StorageMigrationItem_migrationId_status_idx').on(
			table.migrationId,
			table.status,
		),
	],
)

export const OrganizationNote = sqliteTable(
	'OrganizationNote',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		title: text().notNull(),
		content: text().notNull(),
		isPublic: integer({ mode: 'boolean' }).default(true).notNull(),
		priority: text(),
		tags: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		createdById: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		statusId: text().references(() => OrganizationNoteStatus.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		position: real(),
	},
	(table) => [
		index('OrganizationNote_organizationId_statusId_position_idx').on(
			table.organizationId,
			table.statusId,
			table.position,
		),
		index('OrganizationNote_organizationId_updatedAt_idx').on(
			table.organizationId,
			table.updatedAt,
		),
		index('OrganizationNote_createdById_idx').on(table.createdById),
		index('OrganizationNote_organizationId_idx').on(table.organizationId),
	],
)

export const OrganizationNoteStatus = sqliteTable(
	'OrganizationNoteStatus',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		name: text().notNull(),
		color: text().default('#6b7280'),
		position: real(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationNoteStatus_organizationId_name_key').on(
			table.organizationId,
			table.name,
		),
		index('OrganizationNoteStatus_organizationId_position_idx').on(
			table.organizationId,
			table.position,
		),
		index('OrganizationNoteStatus_organizationId_idx').on(table.organizationId),
	],
)

export const OrganizationRole = sqliteTable(
	'OrganizationRole',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		name: text().notNull(),
		description: text().default('').notNull(),
		level: integer().notNull(),
		// NULL identifies a shared platform role. A non-null value makes this a
		// tenant-owned role, which may only be assigned within that organization.
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('OrganizationRole_level_idx').on(table.level),
		index('OrganizationRole_organizationId_idx').on(table.organizationId),
		uniqueIndex('OrganizationRole_shared_name_key')
			.on(sql`lower(${table.name})`)
			.where(sql`${table.organizationId} IS NULL`),
		uniqueIndex('OrganizationRole_organizationId_name_key')
			.on(table.organizationId, sql`lower(${table.name})`)
			.where(sql`${table.organizationId} IS NOT NULL`),
	],
)

export const _OrganizationPermissionToRole = sqliteTable(
	'_OrganizationPermissionToRole',
	{
		A: text()
			.notNull()
			.references(() => OrganizationRole.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		B: text()
			.notNull()
			.references(() => Permission.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [
		index('_OrganizationPermissionToRole_B_index').on(table.B),
		uniqueIndex('_OrganizationPermissionToRole_AB_unique').on(table.A, table.B),
	],
)

export const OrganizationInvitation = sqliteTable(
	'OrganizationInvitation',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		email: text().notNull(),
		// Cascade so deleting an organization (which cascades to its custom
		// roles) is not blocked by a pending invitation. Deleting a role that
		// still has invitations is refused in code instead (App
		// settings/roles, Admin roles).
		organizationRoleId: text()
			.notNull()
			.references(() => OrganizationRole.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		token: text().notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		inviterId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		// Opaque id of a regional staff row this invitation will link to once
		// accepted. Deliberately no foreign key: staff records live in the
		// regional tenant database, never in the control plane.
		staffMemberId: text(),
	},
	(table) => [
		uniqueIndex('OrganizationInvitation_email_organizationId_key').on(
			table.email,
			table.organizationId,
		),
		index('OrganizationInvitation_organizationRoleId_idx').on(
			table.organizationRoleId,
		),
		index('OrganizationInvitation_organizationId_idx').on(table.organizationId),
		uniqueIndex('OrganizationInvitation_token_key').on(table.token),
	],
)

export const OrganizationInviteLink = sqliteTable(
	'OrganizationInviteLink',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		token: text().notNull(),
		organizationRoleId: text()
			.notNull()
			.references(() => OrganizationRole.id, {
				onDelete: 'restrict',
				onUpdate: 'cascade',
			}),
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		// A link is personal: it goes when its creator's account is deleted.
		createdById: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
	},
	(table) => [
		uniqueIndex('OrganizationInviteLink_organizationId_createdById_key').on(
			table.organizationId,
			table.createdById,
		),
		index('OrganizationInviteLink_organizationRoleId_idx').on(
			table.organizationRoleId,
		),
		index('OrganizationInviteLink_createdById_idx').on(table.createdById),
		index('OrganizationInviteLink_organizationId_idx').on(table.organizationId),
		uniqueIndex('OrganizationInviteLink_token_key').on(table.token),
	],
)

export const Permission = sqliteTable(
	'Permission',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		action: text().notNull(),
		entity: text().notNull(),
		access: text().notNull(),
		context: text().default('system').notNull(),
		description: text().default('').notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('Permission_action_entity_access_context_key').on(
			table.action,
			table.entity,
			table.access,
			table.context,
		),
	],
)

export const UserOrganization = sqliteTable(
	'UserOrganization',
	{
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		organizationRoleId: text()
			.notNull()
			.references(() => OrganizationRole.id, {
				onDelete: 'restrict',
				onUpdate: 'cascade',
			}),
		active: integer({ mode: 'boolean' }).default(true).notNull(),
		isDefault: integer({ mode: 'boolean' }).default(false).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		department: text(),
	},
	(table) => [
		index('UserOrganization_organizationRoleId_idx').on(
			table.organizationRoleId,
		),
		index('UserOrganization_organizationId_idx').on(table.organizationId),
		index('UserOrganization_userId_idx').on(table.userId),
		primaryKey({
			columns: [table.userId, table.organizationId],
			name: 'UserOrganization_userId_organizationId_pk',
		}),
	],
)

export const ConfigFlag = sqliteTable(
	'ConfigFlag',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		key: text().notNull(),
		value: text({ mode: 'json' }).notNull(),
		level: text().notNull(),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		userId: text().references(() => User.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		// NULL organization or user ids (system and organization flags) are
		// compared as '' so they are covered too: SQLite treats NULLs in a
		// plain unique index as distinct.
		uniqueIndex('ConfigFlag_key_level_scope_key').on(
			table.key,
			table.level,
			sql`coalesce(${table.organizationId}, '')`,
			sql`coalesce(${table.userId}, '')`,
		),
		index('ConfigFlag_userId_idx').on(table.userId),
		index('ConfigFlag_organizationId_idx').on(table.organizationId),
		index('ConfigFlag_level_idx').on(table.level),
		index('ConfigFlag_key_idx').on(table.key),
	],
)

export const RefreshToken = sqliteTable(
	'RefreshToken',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		tokenHash: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		userAgent: text(),
		ipAddress: text(),
		revoked: integer({ mode: 'boolean' }).default(false).notNull(),
		// Set when the token was rotated (not signed out): the id of its
		// successor. No foreign key, so cleaning up either row is independent.
		replacedById: text(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('RefreshToken_expiresAt_idx').on(table.expiresAt),
		index('RefreshToken_userId_revoked_idx').on(table.userId, table.revoked),
		index('RefreshToken_userId_idx').on(table.userId),
	],
)

export const SSOConfiguration = sqliteTable(
	'SSOConfiguration',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		providerName: text().notNull(),
		issuerUrl: text().notNull(),
		clientId: text().notNull(),
		clientSecret: text().notNull(),
		authorizationUrl: text(),
		tokenUrl: text(),
		userinfoUrl: text(),
		revocationUrl: text(),
		scopes: text().default('openid email profile').notNull(),
		autoDiscovery: integer({ mode: 'boolean' }).default(true).notNull(),
		pkceEnabled: integer({ mode: 'boolean' }).default(true).notNull(),
		autoProvision: integer({ mode: 'boolean' }).default(true).notNull(),
		defaultRole: text().default('member').notNull(),
		attributeMapping: text(),
		isEnabled: integer({ mode: 'boolean' }).default(false).notNull(),
		lastTested: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		requireVerifiedEmail: integer({ mode: 'boolean' }).default(false).notNull(),
		allowedEmailDomains: text(),
		enforceSSOLogin: integer({ mode: 'boolean' }).default(false).notNull(),
	},
	(table) => [
		index('SSOConfiguration_isEnabled_idx').on(table.isEnabled),
		index('SSOConfiguration_organizationId_idx').on(table.organizationId),
		uniqueIndex('SSOConfiguration_organizationId_key').on(table.organizationId),
	],
)

/**
 * Which identity-provider account (subject) signs in as which user, per SSO
 * configuration. Created on a user's first SSO sign-in; afterwards SSO matches
 * on this pair, not on the email the IdP sends, so an IdP cannot sign in as
 * another person by asserting their address.
 *
 * Scoped to the configuration, not the issuer: IdPs such as Entra ID issue a
 * pairwise `sub` per application (client id), so two organizations on one
 * tenant, or one organization that replaces its app registration, see
 * different subjects for the same person. A trigger (migration 0028) deletes a
 * configuration's links when its client id or issuer changes, and Admin can
 * reset one user's link.
 */
export const SSOIdentity = sqliteTable(
	'SSOIdentity',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		ssoConfigId: text()
			.notNull()
			.references(() => SSOConfiguration.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		issuer: text().notNull(),
		subject: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('SSOIdentity_ssoConfigId_subject_key').on(
			table.ssoConfigId,
			table.subject,
		),
		uniqueIndex('SSOIdentity_ssoConfigId_userId_key').on(
			table.ssoConfigId,
			table.userId,
		),
		index('SSOIdentity_userId_idx').on(table.userId),
	],
)

export const SSOSession = sqliteTable(
	'SSOSession',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		sessionId: text()
			.notNull()
			.references(() => Session.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		ssoConfigId: text()
			.notNull()
			.references(() => SSOConfiguration.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		providerUserId: text().notNull(),
		accessToken: text(),
		refreshToken: text(),
		tokenExpiresAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SSOSession_providerUserId_idx').on(table.providerUserId),
		index('SSOSession_ssoConfigId_idx').on(table.ssoConfigId),
		uniqueIndex('SSOSession_sessionId_key').on(table.sessionId),
	],
)

export const AuditLog = sqliteTable(
	'AuditLog',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		userId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		action: text().notNull(),
		details: text().notNull(),
		metadata: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		ipAddress: text(),
		userAgent: text(),
		resourceType: text(),
		resourceId: text(),
		targetUserId: text(),
		severity: text().default('info').notNull(),
		retainUntil: integer({ mode: 'timestamp_ms' }),
		archived: integer({ mode: 'boolean' }).default(false).notNull(),
		integrityHash: text(),
	},
	(table) => [
		index('AuditLog_targetUserId_idx').on(table.targetUserId),
		index('AuditLog_archived_retainUntil_idx').on(
			table.archived,
			table.retainUntil,
		),
		index('AuditLog_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('AuditLog_resourceType_resourceId_idx').on(
			table.resourceType,
			table.resourceId,
		),
		index('AuditLog_severity_idx').on(table.severity),
		index('AuditLog_createdAt_idx').on(table.createdAt),
		index('AuditLog_action_idx').on(table.action),
		index('AuditLog_userId_idx').on(table.userId),
		index('AuditLog_organizationId_idx').on(table.organizationId),
	],
)

export const AuditLogRetentionPolicy = sqliteTable(
	'AuditLogRetentionPolicy',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		retentionDays: integer().default(365).notNull(),
		hotStorageDays: integer().default(180).notNull(),
		archiveEnabled: integer({ mode: 'boolean' }).default(true).notNull(),
		exportEnabled: integer({ mode: 'boolean' }).default(true).notNull(),
		complianceType: text(),
		immutable: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('AuditLogRetentionPolicy_organizationId_idx').on(
			table.organizationId,
		),
		uniqueIndex('AuditLogRetentionPolicy_organizationId_key').on(
			table.organizationId,
		),
	],
)

export const MCPAuthorization = sqliteTable(
	'MCPAuthorization',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		clientName: text().notNull(),
		clientId: text().notNull(),
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		lastUsedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('MCPAuthorization_userId_organizationId_idx').on(
			table.userId,
			table.organizationId,
		),
		index('MCPAuthorization_clientId_idx').on(table.clientId),
		index('MCPAuthorization_organizationId_idx').on(table.organizationId),
		index('MCPAuthorization_userId_idx').on(table.userId),
		uniqueIndex('MCPAuthorization_clientId_key').on(table.clientId),
	],
)

export const MCPAccessToken = sqliteTable(
	'MCPAccessToken',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		authorizationId: text()
			.notNull()
			.references(() => MCPAuthorization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		tokenHash: text().notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		ipAddress: text(),
		userAgent: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('MCPAccessToken_expiresAt_idx').on(table.expiresAt),
		index('MCPAccessToken_tokenHash_idx').on(table.tokenHash),
		index('MCPAccessToken_authorizationId_idx').on(table.authorizationId),
		uniqueIndex('MCPAccessToken_tokenHash_key').on(table.tokenHash),
	],
)

export const MCPRefreshToken = sqliteTable(
	'MCPRefreshToken',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		authorizationId: text()
			.notNull()
			.references(() => MCPAuthorization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		tokenHash: text().notNull(),
		revoked: integer({ mode: 'boolean' }).default(false).notNull(),
		revokedAt: integer({ mode: 'timestamp_ms' }),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		ipAddress: text(),
		userAgent: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('MCPRefreshToken_revoked_idx').on(table.revoked),
		index('MCPRefreshToken_expiresAt_idx').on(table.expiresAt),
		index('MCPRefreshToken_tokenHash_idx').on(table.tokenHash),
		index('MCPRefreshToken_authorizationId_idx').on(table.authorizationId),
		uniqueIndex('MCPRefreshToken_tokenHash_key').on(table.tokenHash),
	],
)

export const WaitlistEntry = sqliteTable(
	'WaitlistEntry',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		points: integer().default(1).notNull(),
		referralCode: text().notNull(),
		hasJoinedDiscord: integer({ mode: 'boolean' }).default(false).notNull(),
		hasEarlyAccess: integer({ mode: 'boolean' }).default(false).notNull(),
		grantedAccessAt: integer({ mode: 'timestamp_ms' }),
		grantedAccessBy: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		referredById: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('WaitlistEntry_grantedAccessBy_idx').on(table.grantedAccessBy),
		index('WaitlistEntry_hasEarlyAccess_idx').on(table.hasEarlyAccess),
		index('WaitlistEntry_points_createdAt_idx').on(
			table.points,
			table.createdAt,
		),
		index('WaitlistEntry_referralCode_idx').on(table.referralCode),
		index('WaitlistEntry_userId_idx').on(table.userId),
		uniqueIndex('WaitlistEntry_referralCode_key').on(table.referralCode),
		uniqueIndex('WaitlistEntry_userId_key').on(table.userId),
		foreignKey(() => ({
			columns: [table.referredById],
			foreignColumns: [table.id],
			name: 'WaitlistEntry_referredById_WaitlistEntry_id_fk',
		}))
			.onUpdate('cascade')
			.onDelete('set null'),
	],
)

export const RateLimitEntry = sqliteTable(
	'RateLimitEntry',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		keyId: text().notNull(),
		keyType: text().notNull(),
		keyValue: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('RateLimitEntry_createdAt_idx').on(table.createdAt),
		index('RateLimitEntry_keyId_createdAt_idx').on(
			table.keyId,
			table.createdAt,
		),
		index('RateLimitEntry_keyId_idx').on(table.keyId),
	],
)

export const MCPClient = sqliteTable(
	'MCPClient',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		clientId: text().notNull(),
		clientName: text().notNull(),
		redirectUris: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('MCPClient_clientId_idx').on(table.clientId),
		uniqueIndex('MCPClient_clientId_key').on(table.clientId),
	],
)

export const BackupCode = sqliteTable(
	'BackupCode',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		codeHash: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		usedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('BackupCode_userId_usedAt_idx').on(table.userId, table.usedAt),
		index('BackupCode_userId_idx').on(table.userId),
	],
)

export const ImpersonationSession = sqliteTable(
	'ImpersonationSession',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		adminUserId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		targetUserId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		ipHash: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [
		index('ImpersonationSession_expiresAt_idx').on(table.expiresAt),
		index('ImpersonationSession_targetUserId_idx').on(table.targetUserId),
		// One active impersonation per admin, enforced by the database so two
		// concurrent starts cannot both insert.
		uniqueIndex('ImpersonationSession_adminUserId_key').on(table.adminUserId),
	],
)

export const DataSubjectRequest = sqliteTable(
	'DataSubjectRequest',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		type: text().notNull(),
		status: text().default('requested').notNull(),
		requestedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		processedAt: integer({ mode: 'timestamp_ms' }),
		completedAt: integer({ mode: 'timestamp_ms' }),
		cancelledAt: integer({ mode: 'timestamp_ms' }),
		scheduledFor: integer({ mode: 'timestamp_ms' }),
		executedAt: integer({ mode: 'timestamp_ms' }),
		failureReason: text(),
		metadata: text(),
		ipAddress: text(),
		userAgent: text(),
	},
	(table) => [
		index('DataSubjectRequest_requestedAt_idx').on(table.requestedAt),
		index('DataSubjectRequest_status_scheduledFor_idx').on(
			table.status,
			table.scheduledFor,
		),
		index('DataSubjectRequest_userId_type_status_idx').on(
			table.userId,
			table.type,
			table.status,
		),
	],
)

export const ApiKey = sqliteTable(
	'ApiKey',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		keyHash: text().notNull(),
		keyPrefix: text().notNull(),
		name: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastUsedAt: integer({ mode: 'timestamp_ms' }),
		expiresAt: integer({ mode: 'timestamp_ms' }),
	},
	(table) => [
		index('ApiKey_keyHash_idx').on(table.keyHash),
		index('ApiKey_organizationId_idx').on(table.organizationId),
		index('ApiKey_userId_idx').on(table.userId),
		uniqueIndex('ApiKey_keyHash_key').on(table.keyHash),
	],
)

/**
 * Promotional popups (#132). Content only, no visitor data: signups go from the
 * browser to the regional tenant-api.
 */
export const SitePopup = sqliteTable(
	'SitePopup',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		/** The operator's own label; never shown to visitors. */
		name: text().notNull(),
		status: text({ enum: ['draft', 'published'] })
			.default('draft')
			.notNull(),
		/** Localized JSON strings (`{"en":"…","ar":"…"}`), like every site text. */
		title: text().notNull().default(''),
		body: text().notNull().default(''),
		buttonLabel: text().notNull().default(''),
		/** Where the button goes when there is no coupon (a site path or https URL). */
		buttonUrl: text(),
		imageUrl: text(),
		/** Optional coupon id (reserved for organizations with online discounts). */
		discountId: text(),
		trigger: text({ enum: ['delay', 'scroll', 'exit'] })
			.default('delay')
			.notNull(),
		/** Seconds for `delay`, percent scrolled for `scroll`; unused for `exit`. */
		triggerValue: integer().default(5).notNull(),
		frequency: text({ enum: ['session', 'day', 'week', 'ever'] })
			.default('day')
			.notNull(),
		/** JSON array: `["all"]` or any of `home`, `menu`, `other`. */
		pages: text().default('["all"]').notNull(),
		startsAt: integer({ mode: 'timestamp_ms' }),
		endsAt: integer({ mode: 'timestamp_ms' }),
		/** Email or phone signup shown in the popup; the contact stays regional. */
		captureContact: text({ enum: ['none', 'email', 'phone'] })
			.default('none')
			.notNull(),
		/** Localized wording of the unchecked consent checkbox. */
		consentText: text().notNull().default(''),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		publishedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SitePopup_organizationId_status_idx').on(
			table.organizationId,
			table.status,
		),
		index('SitePopup_discountId_idx').on(table.discountId),
	],
)

/**
 * A/B tests of one section of one page (#338). The original is the live
 * section (variant `a`); `variantConfig` is the section config of variant `b`.
 * Only one test runs per page. Visitors' variants live in their browsers; the
 * region keeps counts per arm (`site_events_daily.variant`), never a visitor.
 */
export const SiteExperiment = sqliteTable(
	'SiteExperiment',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		pageId: text()
			.notNull()
			.references(() => WebsitePage.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		sectionId: text().notNull(),
		name: text().notNull(),
		status: text({ enum: ['running', 'ended', 'applied'] })
			.default('running')
			.notNull(),
		/** The section config JSON of variant B (localized strings kept). */
		variantConfig: text().notNull(),
		startedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		/** 60 days after the start; the test ends by itself then. */
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		endedAt: integer({ mode: 'timestamp_ms' }),
		endReason: text({
			enum: ['manual', 'applied', 'expired', 'visitor_cap'],
		}),
		/** The arm applied or declared best when the test ended. */
		winner: text({ enum: ['a', 'b'] }),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SiteExperiment_organizationId_status_idx').on(
			table.organizationId,
			table.status,
		),
		// One running test per page, whatever the section.
		uniqueIndex('SiteExperiment_pageId_running_key')
			.on(table.pageId)
			.where(sql`${table.status} = 'running'`),
	],
)

/**
 * Batching of form response emails (#142): at most one email per form per
 * member every 10 minutes. `pendingCount` holds responses that arrived inside
 * the window and goes out in the next email ("3 new responses"). Ids and
 * counts only.
 */
export const FormAlertDigest = sqliteTable(
	'FormAlertDigest',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		/** The regional form id (opaque). */
		formId: text().notNull(),
		lastEmailedAt: integer({ mode: 'timestamp_ms' }),
		pendingCount: integer().default(0).notNull(),
		/** The form name as of the last response, for the batched email. */
		formName: text().notNull().default(''),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('FormAlertDigest_organizationId_userId_formId_key').on(
			table.organizationId,
			table.userId,
			table.formId,
		),
		index('FormAlertDigest_pending_idx').on(table.pendingCount),
	],
)

export const OrganizationAnnouncement = sqliteTable(
	'OrganizationAnnouncement',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		content: text().notNull(),
		type: text().default('info').notNull(),
		isEnabled: integer({ mode: 'boolean' }).default(true).notNull(),
		linkUrl: text(),
		linkLabel: text(),
		linkNewTab: integer({ mode: 'boolean' }).default(true).notNull(),
		position: real(),
		startsAt: integer({ mode: 'timestamp_ms' }),
		endsAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('OrganizationAnnouncement_organizationId_isEnabled_position_idx').on(
			table.organizationId,
			table.isEnabled,
			table.position,
		),
		index('OrganizationAnnouncement_organizationId_idx').on(
			table.organizationId,
		),
	],
)

/**
 * Team chat channels. This table is the source of truth for *who may see a
 * channel*; message content lives in the per-organization `ChatOrg` Durable
 * Object. `access` is `everyone` (every active member) or `restricted`
 * (members whose role is in `OrganizationChatChannelRole`, plus anyone in
 * `OrganizationChatChannelMember`).
 */
export const OrganizationChatChannel = sqliteTable(
	'OrganizationChatChannel',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		name: text().notNull(),
		description: text().default('').notNull(),
		access: text({ enum: ['everyone', 'restricted'] })
			.default('everyone')
			.notNull(),
		kind: text({ enum: ['channel', 'dm', 'group'] })
			.default('channel')
			.notNull(),
		/** Stable key for a 1:1 DM (`userA:userB`, sorted). */
		dmPairKey: text(),
		showHistoryToNewMembers: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('OrganizationChatChannel_organizationId_idx').on(
			table.organizationId,
		),
		uniqueIndex('OrganizationChatChannel_organizationId_name_key')
			.on(table.organizationId, sql`lower(${table.name})`)
			.where(sql`${table.kind} = 'channel'`),
		uniqueIndex('OrganizationChatChannel_organizationId_dmPairKey_key').on(
			table.organizationId,
			table.dmPairKey,
		),
	],
)

export const OrganizationChatChannelRole = sqliteTable(
	'OrganizationChatChannelRole',
	{
		channelId: text()
			.notNull()
			.references(() => OrganizationChatChannel.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		organizationRoleId: text()
			.notNull()
			.references(() => OrganizationRole.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
	},
	(table) => [
		primaryKey({
			columns: [table.channelId, table.organizationRoleId],
			name: 'OrganizationChatChannelRole_channelId_organizationRoleId_pk',
		}),
		index('OrganizationChatChannelRole_organizationRoleId_idx').on(
			table.organizationRoleId,
		),
	],
)

export const OrganizationChatChannelMember = sqliteTable(
	'OrganizationChatChannelMember',
	{
		channelId: text()
			.notNull()
			.references(() => OrganizationChatChannel.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		joinedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.channelId, table.userId],
			name: 'OrganizationChatChannelMember_channelId_userId_pk',
		}),
		index('OrganizationChatChannelMember_userId_idx').on(table.userId),
	],
)

export const OrganizationSiteAsset = sqliteTable(
	'OrganizationSiteAsset',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		type: text().notNull(),
		objectKey: text().notNull(),
		width: integer(),
		height: integer(),
		mimeType: text(),
		status: text().default('processing').notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationSiteAsset_organizationId_type_key').on(
			table.organizationId,
			table.type,
		),
		index('OrganizationSiteAsset_organizationId_type_idx').on(
			table.organizationId,
			table.type,
		),
		index('OrganizationSiteAsset_organizationId_idx').on(table.organizationId),
	],
)

export const OrganizationMediaAsset = sqliteTable(
	'OrganizationMediaAsset',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		objectKey: text().notNull(),
		storageScope: text().default('organization').notNull(),
		mimeType: text().notNull(),
		fileName: text(),
		fileSize: integer(),
		width: integer(),
		height: integer(),
		focalX: real(),
		focalY: real(),
		altText: text(),
		caption: text(),
		source: text().default('library').notNull(),
		/**
		 * Archived assets are hidden from the library and pickers until restored.
		 * The file stays in storage and still counts toward limits.
		 */
		archivedAt: integer({ mode: 'timestamp_ms' }),
		/** `ready`, `processing` or `draft`. Only `ready` can be attached. */
		status: text().default('ready').notNull(),
		/**
		 * The original this asset is an edit of: a studio edit or a
		 * generated clip. Cleared when the original is deleted; never loops.
		 */
		parentAssetId: text().references((): any => OrganizationMediaAsset.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationMediaAsset_organizationId_objectKey_key').on(
			table.organizationId,
			table.objectKey,
		),
		index('OrganizationMediaAsset_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('OrganizationMediaAsset_organizationId_mimeType_idx').on(
			table.organizationId,
			table.mimeType,
		),
		index('OrganizationMediaAsset_createdById_idx').on(table.createdById),
		index('OrganizationMediaAsset_parentAssetId_idx').on(table.parentAssetId),
	],
)

/**
 * A tag on a media asset: lowercase, 1 to 32 characters, up to 20 per
 * asset. `featured` is reserved: the website and the hero video prefer
 * those photos.
 */
export const OrganizationMediaTag = sqliteTable(
	'OrganizationMediaTag',
	{
		assetId: text()
			.notNull()
			.references(() => OrganizationMediaAsset.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		tag: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationMediaTag_assetId_tag_key').on(
			table.assetId,
			table.tag,
		),
		index('OrganizationMediaTag_organizationId_tag_idx').on(
			table.organizationId,
			table.tag,
		),
	],
)

/**
 * Who confirmed they hold a web licence before uploading a custom font, which
 * file it was for, and when. One row per upload. `agreementVersion` is
 * the version of the agreement text in `@repo/common/font-licence`; a changed
 * text asks every member again. `userId` has no foreign key, so deleting a
 * user never rewrites a row. `removedAt` marks a font taken down (by the
 * owner or by Admin after a complaint); the row itself is kept.
 */
export const FontLicenceAcceptance = sqliteTable(
	'FontLicenceAcceptance',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text().notNull(),
		agreementVersion: integer().notNull(),
		/** `heading` or `body`. */
		role: text().notNull(),
		fileName: text().notNull(),
		/** SHA-256 of the uploaded file, hex. */
		fileHash: text().notNull(),
		objectKey: text().notNull(),
		acceptedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		removedAt: integer({ mode: 'timestamp_ms' }),
		/** `owner` or `admin`. */
		removedBy: text(),
		removedByUserId: text(),
		removedReason: text(),
	},
	(table) => [
		index('FontLicenceAcceptance_organizationId_acceptedAt_idx').on(
			table.organizationId,
			table.acceptedAt,
		),
		index('FontLicenceAcceptance_org_user_version_idx').on(
			table.organizationId,
			table.userId,
			table.agreementVersion,
		),
	],
)

export const WebsitePage = sqliteTable(
	'WebsitePage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		title: text().notNull(),
		slug: text().notNull(),
		status: text().default('draft').notNull(),
		template: text().default('blank').notNull(),
		isHomePage: integer({ mode: 'boolean' }).default(false).notNull(),
		position: real(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		// Null once the author's account is deleted: the page belongs to the
		// organization.
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		seoTitle: text(),
		seoDescription: text(),
		seoImageUrl: text(),
		seoNoIndex: integer({ mode: 'boolean' }).default(false).notNull(),
		publishedData: text(),
		/**
		 * Which generated legal page this is: `privacy`, `terms`,
		 * `cookies` or `accessibility`. Null for every other page.
		 */
		legalKind: text(),
		/** The template version the page was last generated from. */
		legalTemplateVersion: integer(),
		/**
		 * Hash of the sections as generated. A page whose current sections hash
		 * differently was edited by the operator and is never regenerated
		 * without a diff and a confirm.
		 */
		legalGeneratedHash: text(),
	},
	(table) => [
		uniqueIndex('WebsitePage_organizationId_legalKind_key')
			.on(table.organizationId, table.legalKind)
			.where(sql`${table.legalKind} IS NOT NULL`),
		uniqueIndex('WebsitePage_organizationId_slug_key').on(
			table.organizationId,
			table.slug,
		),
		index('WebsitePage_organizationId_status_idx').on(
			table.organizationId,
			table.status,
		),
		index('WebsitePage_organizationId_idx').on(table.organizationId),
	],
)

export const WebsitePageSection = sqliteTable(
	'WebsitePageSection',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		pageId: text()
			.notNull()
			.references(() => WebsitePage.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		type: text().notNull(),
		config: text().default('{}').notNull(),
		position: real().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('WebsitePageSection_pageId_position_idx').on(
			table.pageId,
			table.position,
		),
		index('WebsitePageSection_pageId_idx').on(table.pageId),
	],
)

export const WebsiteRedirect = sqliteTable(
	'WebsiteRedirect',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		fromPath: text().notNull(),
		toPath: text().notNull(),
		statusCode: integer().default(301).notNull(),
		/**
		 * Who made it: `manual` (Website, Redirects), `page_rename` or
		 * `page_delete` (added automatically, shown with a badge).
		 */
		source: text().default('manual').notNull(),
		/** The page an automatic redirect was made for; null once it is gone. */
		pageId: text().references(() => WebsitePage.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		isEnabled: integer({ mode: 'boolean' }).default(true).notNull(),
		hitCount: integer().default(0).notNull(),
		lastTriggeredAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('WebsiteRedirect_organizationId_fromPath_key').on(
			table.organizationId,
			table.fromPath,
		),
		index('WebsiteRedirect_organizationId_idx').on(table.organizationId),
		index('WebsiteRedirect_organizationId_isEnabled_idx').on(
			table.organizationId,
			table.isEnabled,
		),
		index('WebsiteRedirect_pageId_idx').on(table.pageId),
	],
)

export const WebsiteNotFoundLog = sqliteTable(
	'WebsiteNotFoundLog',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		path: text().notNull(),
		hitCount: integer().default(1).notNull(),
		firstHitAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastHitAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastReferrer: text(),
		lastUserAgent: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('WebsiteNotFoundLog_organizationId_path_key').on(
			table.organizationId,
			table.path,
		),
		index('WebsiteNotFoundLog_organizationId_lastHitAt_idx').on(
			table.organizationId,
			table.lastHitAt,
		),
		index('WebsiteNotFoundLog_organizationId_hitCount_idx').on(
			table.organizationId,
			table.hitCount,
		),
		index('WebsiteNotFoundLog_organizationId_idx').on(table.organizationId),
	],
)

export const NotificationPreference = sqliteTable(
	'NotificationPreference',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		workflow: text().notNull(),
		email: integer({ mode: 'boolean' }).default(true).notNull(),
		inApp: integer({ mode: 'boolean' }).default(true).notNull(),
		push: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('NotificationPreference_userId_organizationId_workflow_key').on(
			table.userId,
			table.organizationId,
			table.workflow,
		),
	],
)

/**
 * A member's phone registered for operator push (Expo token). The token is
 * unique: signing in as someone else on the same phone moves it.
 */
export const OperatorPushDevice = sqliteTable(
	'OperatorPushDevice',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		token: text().notNull(),
		platform: text().notNull(),
		locale: text().default('en').notNull(),
		deviceName: text(),
		appVersion: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastSeenAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OperatorPushDevice_token_key').on(table.token),
		index('OperatorPushDevice_userId_lastSeenAt_idx').on(
			table.userId,
			table.lastSeenAt,
		),
	],
)

/**
 * One accepted push ticket, kept until Expo's receipt is read (about 15
 * minutes later) so a DeviceNotRegistered answer can delete the stale device.
 */
export const OperatorPushDelivery = sqliteTable(
	'OperatorPushDelivery',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		deviceId: text()
			.notNull()
			.references(() => OperatorPushDevice.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		ticketId: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OperatorPushDelivery_ticketId_key').on(table.ticketId),
		index('OperatorPushDelivery_createdAt_idx').on(table.createdAt),
	],
)

export const Notification = sqliteTable(
	'Notification',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		type: text().notNull(),
		entityId: text().notNull(),
		payload: text().notNull(),
		isRead: integer({ mode: 'boolean' }).default(false).notNull(),
		isSeen: integer({ mode: 'boolean' }).default(false).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('Notification_userId_organizationId_type_entityId_key').on(
			table.userId,
			table.organizationId,
			table.type,
			table.entityId,
		),
		index('Notification_userId_updatedAt_idx').on(
			table.userId,
			table.updatedAt,
		),
		index('Notification_userId_organizationId_updatedAt_idx').on(
			table.userId,
			table.organizationId,
			table.updatedAt,
		),
		index('Notification_userId_createdAt_idx').on(
			table.userId,
			table.createdAt,
		),
		index('Notification_userId_isRead_idx').on(table.userId, table.isRead),
	],
)

export const Organization = sqliteTable(
	'Organization',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		name: text().notNull(),
		slug: text().notNull(),
		description: text(),
		active: integer({ mode: 'boolean' }).default(true).notNull(),
		hasProvisionedDb: integer({ mode: 'boolean' }).default(false).notNull(),
		dataRegion: text().default('us').notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
		planName: text(),
		stripeCustomerId: text(),
		stripeProductId: text(),
		stripeSubscriptionId: text(),
		subscriptionStatus: text(),
		/**
		 * The modules the current plan includes (#127): a JSON array of module
		 * keys (`@repo/common/modules`) read from the payment product's
		 * `modules` metadata and refreshed by the Stripe webhook, the Apps page
		 * and the daily module job. Null: never synced (the plan then includes no
		 * paid module, and no read-only window starts from a guess).
		 */
		planModules: text(),
		planModulesSyncedAt: integer({ mode: 'timestamp_ms' }),
		size: text(),
		// Set only after a DNS TXT proof (see verified-domain.server.ts in App),
		// together with verifiedDomainProvedAt. Readers also require
		// verifiedDomainProvedAt: migration 0025 turned the unproven legacy
		// values into pending claims.
		verifiedDomain: text(),
		verifiedDomainProvedAt: integer({ mode: 'timestamp_ms' }),
		// A claim waiting for its TXT record: the domain and the expected value.
		pendingVerifiedDomain: text(),
		verifiedDomainToken: text(),
		sitePublished: integer({ mode: 'boolean' }).default(false).notNull(),
		customDomain: text(),
		customDomainStatus: text(),
		cloudflareHostnameId: text(),
		siteTheme: text(),
		siteLocales: text(),
		siteDefaultLocale: text().default('en'),
		siteIconKey: text(),
		siteHeaderConfig: text(),
		siteFooterConfig: text(),
		draftHeaderConfig: text(),
		draftFooterConfig: text(),
		draftSiteTheme: text(),
		consentMode: text(),
		legalContact: text(),
		stripeConnectAccountId: text(),
		stripeConnectChargesEnabled: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		stripeConnectPayoutsEnabled: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		checkoutSubEntityId: text(),
		checkoutChargesEnabled: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		checkoutPayoutsEnabled: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		shopPaymentProvider: text().default('stripe').notNull(),
		polarProductId: text(),
		shopProductName: text(),
		shopProductDescription: text(),
		shopProductPriceCents: integer(),
		shopEnabled: integer({ mode: 'boolean' }).default(false).notNull(),
		facebookPixelId: text(),
		googleTagManagerId: text(),
		googleAnalyticsId: text(),
		tiktokPixelId: text(),
		/** Team chat message retention in days; null keeps messages forever. */
		chatRetentionDays: integer(),
		/**
		 * IANA time zone of the organization's single staffing scope: the zone
		 * shifts, time cards and labor days are computed in. Edited in the staff
		 * settings.
		 */
		staffingTimeZone: text().default('UTC').notNull(),
		/** Search engine site verification codes, rendered escaped. */
		googleSiteVerification: text(),
		bingSiteVerification: text(),
		/** IndexNow key, served by Sites at `/<key>.txt`. Generated. */
		indexNowKey: text(),
	},
	(table) => [
		uniqueIndex('Organization_customDomain_key').on(table.customDomain),
		uniqueIndex('Organization_slug_key').on(table.slug),
		uniqueIndex('Organization_verifiedDomain_key').on(table.verifiedDomain),
	],
)

export const PlatformMarketingCampaign = sqliteTable(
	'PlatformMarketingCampaign',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		name: text().notNull(),
		channel: text().notNull(),
		subject: text(),
		content: text().notNull(),
		/** JSON array of email blocks (source of truth for the email designer). */
		contentBlocks: text(),
		/** Design-time rendered HTML for email campaigns. */
		contentHtml: text(),
		status: text().default('Draft').notNull(),
		audience: text().default('all_operators').notNull(),
		targetOrganizationId: text().references(() => Organization.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		targetAudienceCount: integer().default(0).notNull(),
		segmentationRules: text(),
		scheduledAt: integer({ mode: 'timestamp_ms' }),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PlatformMarketingCampaign_status_idx').on(table.status),
		index('PlatformMarketingCampaign_createdAt_idx').on(table.createdAt),
	],
)

export const PlatformMarketingMessage = sqliteTable(
	'PlatformMarketingMessage',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		campaignId: text()
			.notNull()
			.references(() => PlatformMarketingCampaign.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		status: text().default('Processing').notNull(),
		sentAt: integer({ mode: 'timestamp_ms' }),
		openedAt: integer({ mode: 'timestamp_ms' }),
		clickedAt: integer({ mode: 'timestamp_ms' }),
		providerMessageId: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		// One message per user per campaign: a dispatch sends only to the users
		// whose row it inserted, so two dispatches never both send.
		uniqueIndex('PlatformMarketingMessage_campaignId_userId_key').on(
			table.campaignId,
			table.userId,
		),
		index('PlatformMarketingMessage_userId_idx').on(table.userId),
		index('PlatformMarketingMessage_providerMessageId_idx').on(
			table.providerMessageId,
		),
	],
)

export const PlatformMarketingJourney = sqliteTable(
	'PlatformMarketingJourney',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		name: text().notNull(),
		description: text(),
		status: text().default('draft').notNull(),
		triggerType: text().notNull(),
		triggerConfig: text(),
		nodes: text(),
		edges: text(),
		graphJson: text(),
		version: integer().default(1).notNull(),
		publishedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PlatformMarketingJourney_status_idx').on(table.status),
		index('PlatformMarketingJourney_triggerType_idx').on(table.triggerType),
	],
)

export const PlatformJourneyRun = sqliteTable(
	'PlatformJourneyRun',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		journeyId: text()
			.notNull()
			.references(() => PlatformMarketingJourney.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		status: text().default('running').notNull(),
		currentNodeId: text(),
		currentStepNodeId: text(),
		triggerEvent: text(),
		contextData: text(),
		errorMessage: text(),
		startedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		completedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PlatformJourneyRun_journeyId_status_idx').on(
			table.journeyId,
			table.status,
		),
		index('PlatformJourneyRun_userId_idx').on(table.userId),
	],
)

export const PlatformJourneyStepExecution = sqliteTable(
	'PlatformJourneyStepExecution',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		runId: text()
			.notNull()
			.references(() => PlatformJourneyRun.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		nodeId: text().notNull(),
		nodeType: text().notNull(),
		status: text().default('pending').notNull(),
		attempt: integer().default(0).notNull(),
		executionDetails: text(),
		errorMessage: text(),
		executedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PlatformJourneyStepExecution_runId_idx').on(table.runId),
		uniqueIndex('PlatformJourneyStepExecution_runId_nodeId_key').on(
			table.runId,
			table.nodeId,
		),
	],
)

export const SavedReport = sqliteTable(
	'SavedReport',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		scope: text().notNull(),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		createdById: text()
			.notNull()
			.references(() => User.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		title: text().notNull(),
		notes: text().default('').notNull(),
		definition: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SavedReport_organizationId_updatedAt_idx').on(
			table.organizationId,
			table.updatedAt,
		),
		index('SavedReport_scope_updatedAt_idx').on(table.scope, table.updatedAt),
		index('SavedReport_createdById_idx').on(table.createdById),
	],
)

/**
 * A scheduled report email (#121): a saved report, or the ready-made daily
 * summary (`builtIn`), sent at a chosen hour in `timeZone` (the organization's
 * reporting zone: the first location's unless edited). The control plane keeps
 * only the schedule, who gets it and how the last sends went; the region runs
 * the report and sends the email, and reports back a status.
 * `lastRunKey` is the local date of the last run that finished (sent or given
 * up), so a day sends once. A failed run keeps `retryCount` and
 * `nextAttemptAt` until it succeeds or the retries are spent; three failed
 * days in a row set `pausedAt` (`pausedReason` `failures`).
 */
export const ReportSchedule = sqliteTable(
	'ReportSchedule',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		savedReportId: text().references(() => SavedReport.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		/** `daily_summary` for the ready-made one; null for a saved report. */
		builtIn: text(),
		cadence: text().notNull(),
		/** 0 = Sunday ... 6 = Saturday; only for weekly. */
		weekday: integer(),
		hour: integer().notNull(),
		timeZone: text().notNull(),
		/** `en` or `ar`: the language of the email. */
		locale: text().default('en').notNull(),
		createdById: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		pausedAt: integer({ mode: 'timestamp_ms' }),
		pausedReason: text(),
		lastRunKey: text(),
		lastSentAt: integer({ mode: 'timestamp_ms' }),
		lastError: text(),
		failureDays: integer().default(0).notNull(),
		retryCount: integer().default(0).notNull(),
		nextAttemptAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('ReportSchedule_organizationId_idx').on(table.organizationId),
		index('ReportSchedule_savedReportId_idx').on(table.savedReportId),
		index('ReportSchedule_pausedAt_idx').on(table.pausedAt),
	],
)

/**
 * Who receives a scheduled report: organization members only (no free-text
 * address). `unsubscribedAt` is the recipient's own one-click opt-out;
 * `lastStatus` is what the last send did for this person (`sent`,
 * `skipped_no_access`, `skipped_not_member`, `failed`).
 */
export const ReportScheduleRecipient = sqliteTable(
	'ReportScheduleRecipient',
	{
		scheduleId: text()
			.notNull()
			.references(() => ReportSchedule.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		unsubscribedAt: integer({ mode: 'timestamp_ms' }),
		lastStatus: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.scheduleId, table.userId] }),
		index('ReportScheduleRecipient_userId_idx').on(table.userId),
	],
)

// Per-user org dashboards. `config` holds only block types, report/template
// ids and grid positions, never customer data. A user's `home` dashboard is
// created lazily on their first change, and each user has at most one per org.
export const Dashboard = sqliteTable(
	'Dashboard',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		ownerId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		kind: text({ enum: ['home', 'custom'] }).notNull(),
		name: text().notNull(),
		config: text().notNull(), // JSON DashboardConfig
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('Dashboard_organizationId_ownerId_idx').on(
			table.organizationId,
			table.ownerId,
		),
		uniqueIndex('Dashboard_organizationId_ownerId_home_key')
			.on(table.organizationId, table.ownerId)
			.where(sql`${table.kind} = 'home'`),
	],
)

// Custom dashboards shared with other org members. Only the owner shares, and
// a recipient also needs an active membership in the dashboard's org.
export const DashboardShare = sqliteTable(
	'DashboardShare',
	{
		dashboardId: text()
			.notNull()
			.references(() => Dashboard.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		access: text({ enum: ['view', 'edit'] }).notNull(),
		sharedById: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.dashboardId, table.userId],
			name: 'DashboardShare_dashboardId_userId_pk',
		}),
		index('DashboardShare_userId_idx').on(table.userId),
	],
)

// AI phone agent configuration. Holds no caller data: calls, transcripts, and
// caller numbers live in the regional tenant database.
export const PhoneAgent = sqliteTable(
	'PhoneAgent',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		settings: text().notNull(), // JSON PhoneAgentSettings
		publishedFlowVersionId: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('PhoneAgent_organizationId_key').on(table.organizationId),
	],
)

// Platform-owned phone numbers (bought from the carrier by the platform, not
// by organizations). Assigned when `assignedOrganizationId` is set; retired
// numbers stay for history and can't be assigned again.
//
// The `released*` columns quarantine a recycled number: the previous
// organization may still forward its public line to it at the carrier, so
// handing it to another organization too soon sends their callers to the
// wrong agent. `releasedFromOrganizationId` deliberately has no foreign key so
// the quarantine survives the previous organization being deleted.
export const PlatformPhoneNumber = sqliteTable(
	'PlatformPhoneNumber',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		e164: text().notNull(),
		label: text(),
		provider: text().default('twilio').notNull(), // 'twilio'
		assignedOrganizationId: text().references(() => Organization.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		assignedAt: integer({ mode: 'timestamp_ms' }),
		retiredAt: integer({ mode: 'timestamp_ms' }),
		releasedAt: integer({ mode: 'timestamp_ms' }),
		releasedFromOrganizationId: text(),
		releasedWithVerifiedForwarding: integer({ mode: 'boolean' })
			.default(false)
			.notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('PlatformPhoneNumber_e164_key').on(table.e164),
		index('PlatformPhoneNumber_assignedOrganizationId_idx').on(
			table.assignedOrganizationId,
		),
	],
)

export const PhoneAgentNumber = sqliteTable(
	'PhoneAgentNumber',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		// Opaque part of the business the number answers for (a vertical
		// defines what it means). No foreign key: the core doesn't know the table.
		scopeId: text(),
		// The platform number this row answers on; `e164` mirrors its number.
		platformNumberId: text().references(() => PlatformPhoneNumber.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		e164: text().notNull(),
		mode: text().default('forwarding').notNull(), // 'forwarding' | 'dedicated'
		forwardedFrom: text(),
		// Forwarded rows stay inactive until the organization proves it owns
		// `forwardedFrom`, so unverified lines never reach the agent.
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		verifiedAt: integer({ mode: 'timestamp_ms' }),
		verificationCodeHash: text(),
		verificationExpiresAt: integer({ mode: 'timestamp_ms' }),
		verificationAttempts: integer().default(0).notNull(),
		verificationSentAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PhoneAgentNumber_organizationId_idx').on(table.organizationId),
		uniqueIndex('PhoneAgentNumber_e164_key').on(table.e164),
		uniqueIndex('PhoneAgentNumber_platformNumberId_key').on(
			table.platformNumberId,
		),
	],
)

export const PhoneAgentFlowVersion = sqliteTable(
	'PhoneAgentFlowVersion',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		version: integer().notNull(),
		graph: text().notNull(), // JSON FlowGraph
		status: text().default('draft').notNull(), // 'draft' | 'published' | 'archived'
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		publishedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('PhoneAgentFlowVersion_organizationId_version_key').on(
			table.organizationId,
			table.version,
		),
	],
)

export const PhoneAgentTrainingRule = sqliteTable(
	'PhoneAgentTrainingRule',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		// Limits the rule to one scope; null applies everywhere. No foreign key.
		scopeId: text(),
		category: text().notNull(),
		title: text().notNull(),
		description: text().notNull(),
		priority: text().default('medium').notNull(), // 'high' | 'medium' | 'low'
		isActive: integer({ mode: 'boolean' }).default(true).notNull(),
		sortOrder: integer().default(0).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PhoneAgentTrainingRule_organizationId_idx').on(table.organizationId),
	],
)

/**
 * Control-plane outbox for staffing events that must reach the regional
 * tenant database (link a login to a staff row, unlink, erase). Rows carry ids
 * only: never names, contact details, pay, or times. A job drains the table and
 * retries with backoff until the regional node acknowledges.
 */
export const StaffingOutbox = sqliteTable(
	'StaffingOutbox',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		kind: text().notNull(), // 'link_user' | 'unlink_user' | 'erase_user'
		payload: text({ mode: 'json' }).notNull(), // ids only
		status: text().default('pending').notNull(), // 'pending' | 'done' | 'failed'
		attempts: integer().default(0).notNull(),
		nextAttemptAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		lastError: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('StaffingOutbox_status_nextAttemptAt_idx').on(
			table.status,
			table.nextAttemptAt,
		),
		index('StaffingOutbox_organizationId_idx').on(table.organizationId),
	],
)

/**
 * One row per manager emailed about a staffing alert event, written before the
 * email is sent. A redelivered or concurrent event finds the row and sends
 * nothing. Ids only.
 */
export const StaffingAlertEmail = sqliteTable(
	'StaffingAlertEmail',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		eventId: text().notNull(),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('StaffingAlertEmail_organizationId_eventId_userId_key').on(
			table.organizationId,
			table.eventId,
			table.userId,
		),
		index('StaffingAlertEmail_userId_idx').on(table.userId),
	],
)

/**
 * A public job posting (staffing.hiring). Public content only: a role, its
 * description and pay range, and the questions an applicant answers. No person
 * data is ever stored here. Applicants live in the regional tenant database and
 * refer to a posting by this id (ADR 047, decision 8). The careers pages on
 * Sites render published rows server side, and the sanitized description is
 * sanitized again when it is rendered.
 */
export const JobPosting = sqliteTable(
	'JobPosting',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		slug: text().notNull(),
		title: text().notNull(),
		positionName: text().notNull(),
		employmentType: text().default('part_time').notNull(),
		payType: text().default('none').notNull(), // none | hourly | weekly | monthly | yearly
		payMinMinor: integer(),
		payMaxMinor: integer(),
		currency: text().default('USD').notNull(),
		descriptionHtml: text().default('').notNull(), // sanitized HTML
		questions: text({ mode: 'json' }).default([]).notNull(), // screener questions
		// Other-language copy: { [locale]: { title, descriptionHtml, prompts } }.
		translations: text({ mode: 'json' }).default({}).notNull(),
		// The evergreen "General application": offered by default, never expires.
		isGeneral: integer({ mode: 'boolean' }).default(false).notNull(),
		status: text().default('draft').notNull(), // draft | published | closed | expired
		publishedAt: integer({ mode: 'timestamp_ms' }),
		closedAt: integer({ mode: 'timestamp_ms' }),
		expiresAt: integer({ mode: 'timestamp_ms' }),
		createdByUserId: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('JobPosting_organizationId_slug_key').on(
			table.organizationId,
			table.slug,
		),
		index('JobPosting_organizationId_status_idx').on(
			table.organizationId,
			table.status,
		),
		index('JobPosting_status_expiresAt_idx').on(table.status, table.expiresAt),
	],
)

// --- Print shop (operator B2B prints: designs, renders, shipped orders) ---
// Operator business data only: no customer PII. Artwork may embed a print
// vertical's QR codes (capabilities that are printed in public anyway).

export const PrintDesign = sqliteTable(
	'PrintDesign',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		name: text().notNull(),
		product: text().notNull(), // PrintProductKey
		sizeKey: text().notNull(),
		style: text().notNull(), // classic | bold | minimal
		templateVersion: integer().notNull(),
		content: text({ mode: 'json' }).notNull(), // PrintDesignContent
		// `template` (designed here) or `artwork` (a finished file, e.g. Canva).
		source: text().default('template').notNull(),
		artwork: text({ mode: 'json' }), // PrintArtwork, for `artwork` designs
		status: text().default('draft').notNull(), // draft | approved
		// The frozen PrintSnapshot the operator approved; orders print this.
		snapshot: text({ mode: 'json' }),
		snapshotHash: text(),
		approvedAt: integer({ mode: 'timestamp_ms' }),
		approvedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		archivedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PrintDesign_organizationId_updatedAt_idx').on(
			table.organizationId,
			table.updatedAt,
		),
	],
)

// Rendered PDFs in object storage, keyed by a hash of everything that shapes
// the file, so the same input is never rendered twice. Rows also count
// renders per organization for the hourly render limit.
export const PrintRender = sqliteTable(
	'PrintRender',
	{
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		// Hash of the render input; the same input of two orgs is two files.
		hash: text().notNull(),
		objectKey: text().notNull(),
		// 0 while the render is in progress (the row reserves the slot).
		byteLength: integer().default(0).notNull(),
		// Free downloads count against the hourly limit; paid orders do not.
		countsTowardLimit: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.organizationId, table.hash] }),
		index('PrintRender_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
	],
)

// Admin-managed catalog: each shippable product and size maps to one vendor
// SKU. Switching the vendor is an Admin change, never automatic failover.
export const PrintVendorProduct = sqliteTable(
	'PrintVendorProduct',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		product: text().notNull(),
		sizeKey: text().notNull(),
		vendor: text().notNull(), // gelato | prodigi
		vendorSku: text().notNull(),
		bleedMm: integer().default(3).notNull(),
		active: integer({ mode: 'boolean' }).default(true).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('PrintVendorProduct_product_size_active_key')
			.on(table.product, table.sizeKey)
			.where(sql`${table.active} = 1`),
	],
)

// One row (`id = 'default'`): markup and quote rules for shipped prints.
export const PrintSettings = sqliteTable('PrintSettings', {
	id: text().primaryKey().notNull(),
	markupBp: integer().default(3000).notNull(),
	driftHoldBp: integer().default(1000).notNull(),
	quoteTtlMinutes: integer().default(30).notNull(),
	updatedAt: integer({ mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.$onUpdate(() => new Date())
		.notNull(),
})

export const PrintOrder = sqliteTable(
	'PrintOrder',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		placedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		// quote | awaiting_payment | paid | submitting | submitted | in_production
		// | shipped | delivered | held | failed | cancelled | refunded
		status: text().default('quote').notNull(),
		currency: text().default('USD').notNull(),
		itemsCents: integer().notNull(),
		shippingCents: integer().notNull(),
		taxCents: integer().default(0).notNull(),
		totalCents: integer().notNull(),
		wholesaleCents: integer().notNull(),
		markupBp: integer().notNull(),
		quoteExpiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		// The vertical's scope whose address prefilled the ship-to (opaque).
		scopeId: text(),
		recipientName: text().notNull(),
		recipientPhone: text().notNull(),
		addressLine1: text().notNull(),
		addressLine2: text(),
		city: text().notNull(),
		state: text().notNull(),
		postalCode: text().notNull(),
		country: text().default('US').notNull(),
		stripeCheckoutSessionId: text(),
		stripePaymentIntentId: text(),
		holdReason: text(),
		failureReason: text(),
		refundCents: integer().default(0).notNull(),
		paidAt: integer({ mode: 'timestamp_ms' }),
		cancelledAt: integer({ mode: 'timestamp_ms' }),
		refundedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PrintOrder_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('PrintOrder_status_updatedAt_idx').on(table.status, table.updatedAt),
		uniqueIndex('PrintOrder_stripeCheckoutSessionId_key').on(
			table.stripeCheckoutSessionId,
		),
	],
)

export const PrintVendorOrder = sqliteTable(
	'PrintVendorOrder',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		orderId: text()
			.notNull()
			.references(() => PrintOrder.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		vendor: text().notNull(),
		vendorOrderId: text(),
		// pending | submitted | in_production | shipped | delivered | cancelled
		// | failed
		status: text().default('pending').notNull(),
		shippingMethod: text(),
		wholesaleItemsCents: integer().notNull(),
		wholesaleShippingCents: integer().notNull(),
		carrier: text(),
		trackingNumber: text(),
		trackingUrl: text(),
		error: text(),
		submittedAt: integer({ mode: 'timestamp_ms' }),
		shippedAt: integer({ mode: 'timestamp_ms' }),
		deliveredAt: integer({ mode: 'timestamp_ms' }),
		lastEventAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('PrintVendorOrder_orderId_idx').on(table.orderId),
		uniqueIndex('PrintVendorOrder_vendor_vendorOrderId_key').on(
			table.vendor,
			table.vendorOrderId,
		),
	],
)

export const PrintOrderItem = sqliteTable(
	'PrintOrderItem',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		orderId: text()
			.notNull()
			.references(() => PrintOrder.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		vendorOrderId: text().references(() => PrintVendorOrder.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		designId: text()
			.notNull()
			.references(() => PrintDesign.id, {
				onDelete: 'restrict',
				onUpdate: 'cascade',
			}),
		snapshotHash: text().notNull(),
		// The approved snapshot as quoted: files are printed from this copy,
		// never from the design row, which the operator may edit later.
		snapshot: text({ mode: 'json' }).notNull(),
		product: text().notNull(),
		sizeKey: text().notNull(),
		vendor: text().notNull(),
		vendorSku: text().notNull(),
		// Copies of each piece (a set of cards has one piece per card).
		quantity: integer().notNull(),
		pieces: integer().notNull(),
		wholesaleCents: integer().notNull(),
		retailCents: integer().notNull(),
		pdfObjectKey: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [index('PrintOrderItem_orderId_idx').on(table.orderId)],
)

// Vendor webhook deliveries already processed (idempotency).
export const PrintVendorEvent = sqliteTable('PrintVendorEvent', {
	id: text().primaryKey().notNull(), // `${vendor}:${eventId}`
	vendor: text().notNull(),
	receivedAt: integer({ mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.notNull(),
})

/**
 * A member's Canva account, for importing designs into the Print shop and
 * sending prints to Canva. Per organization and user: designs belong to the
 * person's Canva account. Tokens are encrypted (INTEGRATION_ENCRYPTION_KEY);
 * Canva refresh tokens are single use, so a refresh replaces both.
 */
export const PrintCanvaConnection = sqliteTable(
	'PrintCanvaConnection',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		userId: text()
			.notNull()
			.references(() => User.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
		canvaUserId: text(),
		displayName: text(),
		accessToken: text().notNull(),
		refreshToken: text().notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		scope: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('PrintCanvaConnection_organizationId_userId_key').on(
			table.organizationId,
			table.userId,
		),
	],
)

/**
 * A social media account the organization publishes to: a Facebook Page or an
 * Instagram professional account (both through Meta). Shared by the
 * organization's members. The Page access token is encrypted
 * (INTEGRATION_ENCRYPTION_KEY) and never reaches the browser.
 */
export const SocialAccount = sqliteTable(
	'SocialAccount',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		platform: text().notNull(), // facebook | instagram
		// The Page id (Facebook) or Instagram user id.
		externalId: text().notNull(),
		name: text().notNull(),
		username: text(),
		accessToken: text().notNull(),
		// active | needs_reauth (Meta refused the token; connect again)
		status: text().default('active').notNull(),
		connectedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('SocialAccount_organizationId_platform_externalId_key').on(
			table.organizationId,
			table.platform,
			table.externalId,
		),
	],
)

export const SocialPost = sqliteTable(
	'SocialPost',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		body: text().default('').notNull(),
		media: text({ mode: 'json' }).notNull(), // SocialPostMedia[]
		// draft | scheduled | publishing | published | partial | failed
		status: text().default('draft').notNull(),
		scheduledAt: integer({ mode: 'timestamp_ms' }),
		publishedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SocialPost_organizationId_scheduledAt_idx').on(
			table.organizationId,
			table.scheduledAt,
		),
		index('SocialPost_status_scheduledAt_idx').on(
			table.status,
			table.scheduledAt,
		),
	],
)

// One row per account a post goes to. The platform and account name are
// copied so the history stays readable after the account is disconnected.
export const SocialPostTarget = sqliteTable(
	'SocialPostTarget',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		postId: text()
			.notNull()
			.references(() => SocialPost.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		socialAccountId: text().references(() => SocialAccount.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		platform: text().notNull(),
		accountName: text().notNull(),
		// pending | publishing | published | failed
		status: text().default('pending').notNull(),
		externalPostId: text(),
		permalink: text(),
		error: text(),
		attempts: integer().default(0).notNull(),
		publishedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SocialPostTarget_postId_idx').on(table.postId),
		index('SocialPostTarget_socialAccountId_idx').on(table.socialAccountId),
	],
)

export const SsoFailureEvent = sqliteTable(
	'SsoFailureEvent',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		errorType: text().notNull(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SsoFailureEvent_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
	],
)

export const SsoFailureNotice = sqliteTable('SsoFailureNotice', {
	organizationId: text()
		.primaryKey()
		.references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
	lastNotifiedAt: integer({ mode: 'timestamp_ms' }).notNull(),
	lastErrorType: text().notNull(),
})

export const WebsiteVersion = sqliteTable(
	'WebsiteVersion',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		/** Null for `chrome` and `theme`. */
		pageId: text(),
		/** `page`, `chrome` or `theme`. */
		kind: text().notNull(),
		/** The page's title and slug when it was published (shown after deletion). */
		title: text(),
		slug: text(),
		/**
		 * JSON. Page: the sections array the site serves. Chrome:
		 * `{ header, footer }` (config strings). Theme: the theme config string.
		 */
		snapshot: text().notNull(),
		contentHash: text().notNull(),
		/** JSON counts of what changed against the version before it. */
		summary: text(),
		publishedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		publishedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		/** The version this one was restored from, when its draft came from one. */
		restoredFromId: text(),
		/** Set when the page was deleted; the purge job uses it. */
		deletedAt: integer({ mode: 'timestamp_ms' }),
	},
	(table) => [
		index('WebsiteVersion_organizationId_pageId_publishedAt_idx').on(
			table.organizationId,
			table.pageId,
			table.publishedAt,
		),
		index('WebsiteVersion_organizationId_kind_publishedAt_idx').on(
			table.organizationId,
			table.kind,
			table.publishedAt,
		),
		index('WebsiteVersion_deletedAt_idx').on(table.deletedAt),
	],
)

export const WebsiteScheduledPublish = sqliteTable(
	'WebsiteScheduledPublish',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		pageId: text().references(() => WebsitePage.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		scopeKey: text().notNull(),
		/** `page` or `site`. */
		kind: text().notNull(),
		snapshot: text().notNull(),
		runAt: integer({ mode: 'timestamp_ms' }).notNull(),
		/** `scheduled`, `running`, `done`, `cancelled` or `failed`. */
		status: text().default('scheduled').notNull(),
		attempts: integer().default(0).notNull(),
		lastError: text(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		claimedAt: integer({ mode: 'timestamp_ms' }),
		completedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('WebsiteScheduledPublish_active_scope_key')
			.on(table.organizationId, table.scopeKey)
			.where(sql`${table.status} IN ('scheduled', 'running')`),
		index('WebsiteScheduledPublish_status_runAt_idx').on(
			table.status,
			table.runAt,
		),
		index('WebsiteScheduledPublish_organizationId_idx').on(
			table.organizationId,
		),
	],
)

/**
 * A numbered version of one platform agreement: `terms`, `privacy`,
 * `payments`, `text_marketing` or `dpa`. `title` and `summary` are
 * locale-keyed JSON. A version with `requiredBy` blocks the dashboard for
 * owners after that date; before it the dialog can be postponed. `scope` is
 * `always` (asked of every owner) or `module` (asked when that module is
 * turned on). Business data, not customer data.
 */
export const LegalAgreement = sqliteTable(
	'LegalAgreement',
	{
		key: text().notNull(),
		version: integer().notNull(),
		title: text().notNull(),
		url: text().notNull(),
		summary: text(),
		scope: text().default('always').notNull(),
		publishedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		requiredBy: integer({ mode: 'timestamp_ms' }),
	},
	(table) => [
		primaryKey({
			columns: [table.key, table.version],
			name: 'LegalAgreement_key_version_pk',
		}),
	],
)

/**
 * Who accepted which agreement version, and when. Append-only: triggers
 * refuse every update and every delete except the cascade of a deleted
 * organization. `organizationId` is null for the acceptance a person gives at
 * sign-up, before any organization exists; creating an organization copies it
 * as `signup`. `userId` has no foreign key, so deleting a user never rewrites
 * a row. `ipHash` is an HMAC of the address, never the address.
 */
export const LegalAcceptance = sqliteTable(
	'LegalAcceptance',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		agreementKey: text().notNull(),
		version: integer().notNull(),
		organizationId: text().references(() => Organization.id, {
			onDelete: 'cascade',
			onUpdate: 'cascade',
		}),
		userId: text(),
		acceptedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		ipHash: text(),
		/** `signup`, `dialog`, `module`, `seed`, or `backfill`. */
		source: text().default('dialog').notNull(),
	},
	(table) => [
		foreignKey({
			columns: [table.agreementKey, table.version],
			foreignColumns: [LegalAgreement.key, LegalAgreement.version],
			name: 'LegalAcceptance_agreement_fk',
		}),
		uniqueIndex('LegalAcceptance_org_agreement_key')
			.on(table.organizationId, table.agreementKey, table.version)
			.where(sql`${table.organizationId} IS NOT NULL`),
		uniqueIndex('LegalAcceptance_user_signup_key')
			.on(table.userId, table.agreementKey, table.version)
			.where(sql`${table.organizationId} IS NULL`),
		index('LegalAcceptance_organizationId_idx').on(table.organizationId),
		index('LegalAcceptance_agreementKey_version_idx').on(
			table.agreementKey,
			table.version,
		),
	],
)

/**
 * A cancellation or downgrade request submitted by an organization owner.
 * One open request (`status = 'requested'`) per organization at a time.
 */
export const SubscriptionChangeRequest = sqliteTable(
	'SubscriptionChangeRequest',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		requestedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		/** `cancel_organization`, `cancel_locations` or `downgrade`. */
		kind: text().notNull(),
		locationIds: text(),
		targetPlan: text(),
		reason: text().notNull(),
		subReason: text(),
		note: text(),
		effectiveAt: integer({ mode: 'timestamp_ms' }),
		retentionOffer: text(),
		/** `requested`, `handled` or `withdrawn`. */
		status: text().default('requested').notNull(),
		handledById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		handledAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('SubscriptionChangeRequest_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('SubscriptionChangeRequest_status_createdAt_idx').on(
			table.status,
			table.createdAt,
		),
		uniqueIndex('SubscriptionChangeRequest_open_organizationId_key')
			.on(table.organizationId)
			.where(sql`${table.status} = 'requested'`),
	],
)

/**
 * A host an organization's site is served on (#139): the primary, or a
 * redirecting extra (the other form of the primary, an old domain). One row
 * per host, unique across organizations. `Organization.customDomain` stays the
 * denormalized primary host for one release; every public lookup reads both.
 * `method` is how the host reaches us: `cname` (the operator adds records),
 * `nameservers` or `registered` (a `ManagedDomain` zone holds them).
 * `verification` is the ownership and certificate records Cloudflare asked
 * for; `checks` the last per-record DNS result. Operator data only.
 */
export const SiteDomain = sqliteTable(
	'SiteDomain',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		hostname: text().notNull(),
		isPrimary: integer({ mode: 'boolean' }).default(false).notNull(),
		managedDomainId: text().references(() => ManagedDomain.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		method: text().default('cname').notNull(),
		cloudflareHostnameId: text(),
		/** `pending`, `active`, `moved`, `blocked`, `error` or `expired`. */
		status: text().default('pending').notNull(),
		sslStatus: text(),
		ownershipStatus: text(),
		verification: text(),
		checks: text(),
		lastError: text(),
		pendingSince: integer({ mode: 'timestamp_ms' }),
		lastCheckedAt: integer({ mode: 'timestamp_ms' }),
		/** The "still not connected" email after 7 days pending. */
		reminderSentAt: integer({ mode: 'timestamp_ms' }),
		/** The "your domain is live" notice, sent once. */
		liveNotifiedAt: integer({ mode: 'timestamp_ms' }),
		addedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('SiteDomain_hostname_key').on(table.hostname),
		uniqueIndex('SiteDomain_primary_key')
			.on(table.organizationId)
			.where(sql`${table.isPrimary} = 1`),
		index('SiteDomain_organizationId_idx').on(table.organizationId),
		index('SiteDomain_status_pendingSince_idx').on(
			table.status,
			table.pendingSince,
		),
		index('SiteDomain_managedDomainId_idx').on(table.managedDomainId),
	],
)

/**
 * A domain whose DNS we host (#283) or that we registered (#183): the one zone
 * model every domain feature shares (records, buying, forwarding). `source` is
 * `nameservers` (the operator moved an existing domain), `registered` or
 * `transferred`. The zone lives at the DNS provider (`zoneId`); `scan` is what
 * the pre-move scan found; `registrantContact` is the business contact,
 * encrypted with INTEGRATION_ENCRYPTION_KEY. Operator data, no customer PII.
 */
export const ManagedDomain = sqliteTable(
	'ManagedDomain',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		fqdn: text().notNull(),
		source: text().default('nameservers').notNull(),
		zoneProvider: text(),
		zoneId: text(),
		nameservers: text(),
		/** `pending` (move not seen yet), `active`, `moved` (left again) or `failed`. */
		zoneStatus: text().default('pending').notNull(),
		nsPendingSince: integer({ mode: 'timestamp_ms' }),
		nsCheckedAt: integer({ mode: 'timestamp_ms' }),
		nsVerifiedAt: integer({ mode: 'timestamp_ms' }),
		scan: text(),
		/** The operator typed the confirmation for a move that might lose mail. */
		emailRiskConfirmedAt: integer({ mode: 'timestamp_ms' }),
		registrar: text(),
		registrarDomainId: text(),
		/** `none`, `pending`, `registering`, `active`, `failed`, `transfer_pending`, `transferred_out`, `expired`. */
		registrationStatus: text().default('none').notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }),
		autoRenew: integer({ mode: 'boolean' }).default(true).notNull(),
		locked: integer({ mode: 'boolean' }).default(true).notNull(),
		privacy: integer({ mode: 'boolean' }).default(true).notNull(),
		registrantContact: text(),
		registrantEmailConfirmedAt: integer({ mode: 'timestamp_ms' }),
		/** Renewal reminders already sent (`{"30":ts,"7":ts}`) for the current term. */
		reminders: text(),
		renewalFailedSince: integer({ mode: 'timestamp_ms' }),
		renewalAttemptedAt: integer({ mode: 'timestamp_ms' }),
		lastJobId: text(),
		emailForwardingEnabledAt: integer({ mode: 'timestamp_ms' }),
		/** Confirmed in words: turning forwarding on cuts off the mail provider. */
		emailForwardingMxConfirmedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('ManagedDomain_fqdn_key').on(table.fqdn),
		index('ManagedDomain_organizationId_idx').on(table.organizationId),
		index('ManagedDomain_zoneStatus_idx').on(table.zoneStatus),
		index('ManagedDomain_registrationStatus_expiresAt_idx').on(
			table.registrationStatus,
			table.expiresAt,
		),
	],
)

/**
 * One DNS record of a managed zone (#283). `managedBy` marks records we write
 * for the site, email forwarding or sending: those are read-only to the
 * operator. `name` is fully qualified. Every change is also an audit entry.
 */
export const DomainRecord = sqliteTable(
	'DomainRecord',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		managedDomainId: text()
			.notNull()
			.references(() => ManagedDomain.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		type: text().notNull(),
		name: text().notNull(),
		content: text().notNull(),
		ttl: integer().default(1).notNull(),
		priority: integer(),
		proxied: integer({ mode: 'boolean' }).default(false).notNull(),
		/** `site`, `email_forwarding`, `email_sending`, `registrar`; null is the operator's. */
		managedBy: text(),
		/** `imported`, `user` or `managed`. */
		source: text().default('user').notNull(),
		providerRecordId: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('DomainRecord_managedDomainId_idx').on(table.managedDomainId),
	],
)

/**
 * A background step of a domain (#183): `register`, `transfer_in`, `renew`,
 * `transfer_out`. Idempotent by `idempotencyKey`; `step` is what the progress
 * screen shows; `error` is a code, never a provider message with contact data.
 */
export const DomainJob = sqliteTable(
	'DomainJob',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		managedDomainId: text().references(() => ManagedDomain.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		kind: text().notNull(),
		/** `queued`, `running`, `succeeded`, `failed` or `cancelled`. */
		status: text().default('queued').notNull(),
		step: text(),
		attempts: integer().default(0).notNull(),
		error: text(),
		idempotencyKey: text().notNull(),
		runAfter: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		params: text(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		completedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('DomainJob_idempotencyKey_key').on(table.idempotencyKey),
		index('DomainJob_status_runAfter_idx').on(table.status, table.runAfter),
		index('DomainJob_organizationId_idx').on(table.organizationId),
		index('DomainJob_managedDomainId_idx').on(table.managedDomainId),
	],
)

/**
 * What an organization paid for a domain (#183): Stripe ids and amounts only.
 * `status` is `pending`, `succeeded`, `failed`, `refunded` or `refund_failed`.
 * A failed registration refunds the charge; the refund id is kept.
 */
export const DomainCharge = sqliteTable(
	'DomainCharge',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		managedDomainId: text().references(() => ManagedDomain.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		jobId: text().references(() => DomainJob.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		/** `registration`, `renewal` or `transfer_in`. */
		kind: text().notNull(),
		amountCents: integer().notNull(),
		currency: text().default('usd').notNull(),
		idempotencyKey: text().notNull(),
		stripePaymentIntentId: text(),
		stripeRefundId: text(),
		status: text().default('pending').notNull(),
		failureCode: text(),
		refundedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('DomainCharge_idempotencyKey_key').on(table.idempotencyKey),
		index('DomainCharge_organizationId_idx').on(table.organizationId),
		index('DomainCharge_managedDomainId_idx').on(table.managedDomainId),
	],
)

/**
 * One forwarding address on a managed domain (#276). `localPart` is `*` for the
 * catch-all. The destination is the organization's own inbox (an operator
 * address, not customer data); mail contents never reach us. `status` is
 * `pending_confirmation`, `active`, `failing` or `disabled`.
 */
export const DomainEmailForward = sqliteTable(
	'DomainEmailForward',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		managedDomainId: text()
			.notNull()
			.references(() => ManagedDomain.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		localPart: text().notNull(),
		destination: text().notNull(),
		status: text().default('pending_confirmation').notNull(),
		providerRuleId: text(),
		lastForwardedAt: integer({ mode: 'timestamp_ms' }),
		lastError: text(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('DomainEmailForward_domain_localPart_key').on(
			table.managedDomainId,
			table.localPart,
		),
		index('DomainEmailForward_status_idx').on(table.status),
	],
)

/**
 * How an organization's customer email is sent (#103): the sender name, a
 * reply-to the operator proved with a code, and an optional custom sending
 * domain (SPF, DKIM, return path). Business identity, never customer data. The
 * region reads it through the organization metadata the App serves to
 * tenant-api. `domainStatus` is `none`, `pending`, `verified` or `failed`;
 * `dataRegion` is the region the domain was set up in (a region change needs a
 * new check).
 */
export const OrganizationEmailSender = sqliteTable(
	'OrganizationEmailSender',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		senderName: text(),
		replyTo: text(),
		replyToVerifiedAt: integer({ mode: 'timestamp_ms' }),
		pendingReplyTo: text(),
		replyToCodeHash: text(),
		replyToCodeExpiresAt: integer({ mode: 'timestamp_ms' }),
		replyToCodeAttempts: integer().default(0).notNull(),
		replyToCodeSentAt: integer({ mode: 'timestamp_ms' }),
		localPart: text().default('hello').notNull(),
		domain: text(),
		domainStatus: text().default('none').notNull(),
		dkimSelector: text(),
		providerRef: text(),
		/** JSON: the SPF, DKIM and return-path records to add, each with its last result. */
		dnsRecords: text(),
		dataRegion: text(),
		checkedAt: integer({ mode: 'timestamp_ms' }),
		verifiedAt: integer({ mode: 'timestamp_ms' }),
		failedAt: integer({ mode: 'timestamp_ms' }),
		fallbackNotifiedAt: integer({ mode: 'timestamp_ms' }),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('OrganizationEmailSender_organizationId_key').on(
			table.organizationId,
		),
		uniqueIndex('OrganizationEmailSender_domain_key')
			.on(table.domain)
			.where(sql`${table.domain} IS NOT NULL`),
		index('OrganizationEmailSender_domainStatus_idx').on(table.domainStatus),
	],
)

/**
 * One request to turn 3 to 6 of the organization's own photos into a looping
 * hero clip. The live hero never changes until `accepted`: the clip is
 * a media asset (`status` of the asset is `draft` until accepted) previewed in
 * the editor first. `status`: `queued`, `rendering`, `ready`, `failed`,
 * `accepted` or `discarded`.
 */
export const HeroVideoGeneration = sqliteTable(
	'HeroVideoGeneration',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		requestedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		/** `slow_pans`, `quick_cuts` or `warm_fade`. */
		style: text().notNull(),
		/** JSON array of the media asset ids used as stills, in order. */
		photoAssetIds: text().notNull(),
		/** `picked` or `auto`. */
		selection: text().default('picked').notNull(),
		/** The page whose hero this is for: the "it is ready" notice opens it. */
		pageId: text(),
		durationSeconds: integer().notNull(),
		status: text().default('queued').notNull(),
		attempts: integer().default(0).notNull(),
		videoAssetId: text().references(() => OrganizationMediaAsset.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		posterAssetId: text().references(() => OrganizationMediaAsset.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		/** A short machine reason when `failed` (`renderer_failed`, ...). */
		error: text(),
		startedAt: integer({ mode: 'timestamp_ms' }),
		completedAt: integer({ mode: 'timestamp_ms' }),
		acceptedAt: integer({ mode: 'timestamp_ms' }),
		acceptedById: text(),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('HeroVideoGeneration_organizationId_createdAt_idx').on(
			table.organizationId,
			table.createdAt,
		),
		index('HeroVideoGeneration_status_idx').on(table.status),
	],
)

/** Search Console totals per day, aggregate only. */
export const SearchConsoleDaily = sqliteTable(
	'SearchConsoleDaily',
	{
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		date: text().notNull(),
		clicks: integer().default(0).notNull(),
		impressions: integer().default(0).notNull(),
		position: real(),
	},
	(table) => [
		primaryKey({
			columns: [table.organizationId, table.date],
			name: 'SearchConsoleDaily_organizationId_date_pk',
		}),
	],
)

/**
 * Top search queries and pages for the last 28 days, replaced on every
 * daily fetch. `kind` is `query` or `page`.
 */
export const SearchConsoleTop = sqliteTable(
	'SearchConsoleTop',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		kind: text().notNull(),
		value: text().notNull(),
		clicks: integer().default(0).notNull(),
		impressions: integer().default(0).notNull(),
		position: real(),
		fetchedAt: integer({ mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [
		index('SearchConsoleTop_organizationId_kind_idx').on(
			table.organizationId,
			table.kind,
		),
	],
)

/** When each URL was last sent to IndexNow: once per URL per hour. */
export const IndexNowPing = sqliteTable(
	'IndexNowPing',
	{
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		url: text().notNull(),
		lastPingedAt: integer({ mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.organizationId, table.url],
			name: 'IndexNowPing_organizationId_url_pk',
		}),
	],
)

/**
 * What Admin tells an app about versions: one row per app kind and platform.
 * The recommended version shows a dismissable banner, the minimum a blocking
 * screen. Nothing here is personal: the public policy route returns these
 * fields and no more.
 */
export const AppVersionPolicy = sqliteTable(
	'AppVersionPolicy',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		app: text({ enum: ['operator', 'customer'] }).notNull(),
		platform: text({ enum: ['ios', 'android'] }).notNull(),
		recommendedVersion: text(),
		minimumVersion: text(),
		/** Shown with the banner or the blocking screen; plain text, never HTML. */
		message: text(),
		storeUrl: text(),
		updatedById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex('AppVersionPolicy_app_platform_key').on(
			table.app,
			table.platform,
		),
	],
)

/**
 * An organization's own saved email layouts for broadcasts and automations.
 * Control plane only: a template is a name and the designer's blocks, never an
 * audience, coupon or schedule, and it holds no customer data.
 */
export const MarketingEmailTemplate = sqliteTable(
	'MarketingEmailTemplate',
	{
		id: text()
			.primaryKey()
			.$defaultFn(() => createId())
			.notNull(),
		organizationId: text()
			.notNull()
			.references(() => Organization.id, {
				onDelete: 'cascade',
				onUpdate: 'cascade',
			}),
		name: text().notNull(),
		// `emailBlocksSchema` JSON (`@repo/common/email-blocks`).
		blocks: text().notNull(),
		createdById: text().references(() => User.id, {
			onDelete: 'set null',
			onUpdate: 'cascade',
		}),
		createdAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: integer({ mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		// One name per organization (`template_name_taken`).
		uniqueIndex('MarketingEmailTemplate_organizationId_name_key').on(
			table.organizationId,
			table.name,
		),
	],
)
