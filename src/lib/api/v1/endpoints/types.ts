import type { ApiResult } from '../request.js';
import type {
	ApiClient,
	ApiClientCreateBody,
	ApiClientListParams,
	ApiClientUpdateBody,
	ApiContact,
	ApiContactCreateBody,
	ApiContactListParams,
	ApiContactUpdateBody,
	ApiLead,
	ApiLeadConvertBody,
	ApiLeadConvertResult,
	ApiLeadCreateBody,
	ApiLeadListParams,
	ApiLeadUpdateBody,
	ApiDocumentBrowseParams,
	ApiDocumentBrowseResult,
	ApiDocumentDownloadResult,
	ApiDocumentEntityType,
	ApiAuditEvent,
	ApiAuditEventListParams,
	ApiAssistantMessageRecord,
	ApiAssistantThread,
	ApiAssistantThreadDetail,
	ApiAssistantJobCreateBody,
	ApiAssistantJobDetail,
	ApiAssistantJobListResponse,
	ApiAssistantJobRunResult,
	ApiAssistantJobStatus,
	ApiAssistantJobUpdateBody,
	ApiAssistantScheduledJob,
	ApiTimelineEntityType,
	ApiTimelineEvent,
	ApiTimelineEventCreateBody,
	ApiTimelineEventListParams,
	ApiTimelineEventUpdateBody,
	ApiDocumentFinalizeBody,
	ApiDocumentFolderCreateBody,
	ApiDocumentFolderPatchBody,
	ApiDocumentFolderResult,
	ApiDocumentLinkResult,
	ApiDocumentMoveBody,
	ApiDocumentRenameBody,
	ApiDocumentResult,
	ApiDocumentUploadIntentBody,
	ApiDocumentUploadIntentResult,
	ApiDashboardSummary,
	ApiOrganisationBranding,
	ApiOrganisationConfiguration,
	ApiOrganisationConfigurationPatch,
	ApiOrganisationLogoFinalizeBody,
	ApiOrganisationLogoUploadIntent,
	ApiOrganisationLogoUploadIntentBody,
	ApiOrganisationCreateBody,
	ApiOrganisationCreateResult,
	ApiOrganisationMembership,
	ApiOrganisationInvitation,
	ApiOrganisationInvitationAcceptBody,
	ApiOrganisationInvitationAcceptResult,
	ApiOrganisationInvitationCreateBody,
	ApiOrganisationManagedMember,
	ApiOrganisationMemberPatch,
	ApiOrganisationOwnershipTransferResult,
	ApiProfilePreferences,
	ApiProfilePreferencesPatch,
	ApiInvoice,
	ApiInvoiceCreateBody,
	ApiInvoiceDocument,
	ApiInvoiceFromQuoteBody,
	ApiInvoiceListParams,
	ApiInvoiceSendBody,
	ApiInvoiceMarkSentBody,
	ApiInvoiceUpdateBody,
	ApiInvoiceVoidBody,
	ApiBill,
	ApiBillCreateBody,
	ApiBillDocument,
	ApiBillListParams,
	ApiBillUpdateBody,
	ApiBillVoidBody,
	ApiVendor,
	ApiVendorCreateBody,
	ApiVendorListParams,
	ApiVendorUpdateBody,
	ApiProduct,
	ApiProductAdjustStockBody,
	ApiProductCategory,
	ApiProductCategoryCreateBody,
	ApiProductCategoryListParams,
	ApiProductCreateBody,
	ApiProductListParams,
	ApiProductUpdateBody,
	ApiQuote,
	ApiQuoteCreateBody,
	ApiQuoteDocument,
	ApiQuoteListParams,
	ApiQuoteUpdateBody,
	ApiTaxRate,
	ApiTaxRateCreateBody,
	ApiTaxRateListParams,
	ApiTaxRatePatchBody,
	ApiTask,
	ApiTaskCreateBody,
	ApiTaskListParams,
	ApiTaskUpdateBody,
	ApiNote,
	ApiNoteCreateBody,
	ApiNoteListItem,
	ApiNoteListParams,
	ApiNoteUpdateBody,
	ApiMeeting,
	ApiMeetingCreateBody,
	ApiMeetingDocument,
	ApiMeetingListParams,
	ApiMeetingTranscriptAttachBody,
	ApiMeetingUpdateBody,
	ApiProject,
	ApiProjectCard,
	ApiProjectCardCreateBody,
	ApiProjectCardUpdateBody,
	ApiProjectColumn,
	ApiProjectColumnCreateBody,
	ApiProjectColumnUpdateBody,
	ApiProjectCreateBody,
	ApiProjectDocument,
	ApiProjectListParams,
	ApiProjectUpdateBody,
	ApiCalendarConnection,
	ApiCalendarCaldavPutBody,
	ApiCalendarOAuthStart,
	ApiCalendarProvider,
	ApiCalendarTestResult,
	ApiNotificationListParams,
	ApiNotificationUnreadCount,
	ApiOrgMember,
	ApiUserNotification,
	ApiMailboxAccount,
	ApiMailboxOAuthProvider,
	ApiMailboxOAuthStart,
	ApiMailboxPutBody,
	ApiMailboxSyncIntervalPatchResult,
	ApiMailboxSyncResult,
	ApiMailboxTestResult,
	AgentInboxPage,
	AgentInboxMessage,
	AgentInboxAction,
	ApiOrgAgentEmailAccount,
	ApiOrgAgentEmailPutBody,
	ApiOrgAgentEmailRun,
	ApiOrgAgentEmailSyncResult,
	ApiOrgAgentEmailTestResult,
	ApiOrgInvoiceEmailAccount,
	ApiOrgInvoiceEmailPutBody,
	ApiOrgInvoiceEmailTestResult,
	ApiAiIntegration,
	ApiAiIntegrationConnectBody,
	ApiAiModelUpdateBody,
	ApiAiModelsBundle,
	ApiAiProvider,
	ApiOrgApiKey,
	ApiOrgApiKeyCreateBody,
	ApiOrgApiKeyCreateResult,
	ApiAiInvoiceChaseGenerateBody,
	ApiAiComposeGenerateBody,
	ApiAiPrompts,
	ApiAiPromptsUpdateBody,
	ApiAiSuggestion,
	ApiAiSuggestionGenerateBody,
	ApiEmailMessage,
	ApiEmailMessageComposeBody,
	ApiEmailMessageReplyBody,
	ApiEmailMessageShareBody,
	ApiEmailMessageShareResult,
	ApiEmailTemplate,
	ApiEmailTemplateCreateBody,
	ApiEmailTemplateListParams,
	ApiEmailTemplateUpdateBody,
	ApiEntityTag,
	ApiTag,
	ApiTagCreateBody,
	ApiTagListParams,
	ApiTagUpdateBody,
	ApiOrgMailbox,
	ApiCampaign,
	ApiCampaignEvent,
	ApiCampaignAudiencePreview,
	ApiCampaignCreateBody,
	ApiCampaignListParams,
	ApiCampaignRecipient,
	ApiCampaignUpdateBody,
	ApiPlaybook,
	ApiPlaybookCreateBody,
	ApiPlaybookListParams,
	ApiPlaybookRun,
	ApiPlaybookRunCreateBody,
	ApiPlaybookUpdateBody,
	ApiEntityEmailType,
	ApiMyEmailMessageListParams,
	ApiRecurringInvoiceCreateBody,
	ApiRecurringInvoiceDocument,
	ApiRecurringInvoiceListParams,
	ApiRecurringInvoicePreviewBody,
	ApiRecurringInvoicePreviewResult,
	ApiRecurringInvoiceRun,
	ApiRecurringInvoiceRunDocument,
	ApiRecurringInvoiceRunListParams,
	ApiRecurringInvoiceRunNowResult,
	ApiRecurringInvoiceSchedule,
	ApiRecurringInvoiceUpdateBody,
	ApiPayment,
	ApiPaymentAllocateBody,
	ApiPaymentCreateBody,
	ApiPaymentDocument,
	ApiPaymentListParams,
	ApiPaymentReverseBody
} from '../types.js';

export interface OrganisationsEndpoints {
	list(signal?: AbortSignal): Promise<ApiOrganisationMembership[]>;
	create(
		body: ApiOrganisationCreateBody,
		signal?: AbortSignal
	): Promise<ApiOrganisationCreateResult>;
}

export interface OrgMembersEndpoints {
	list(signal?: AbortSignal): Promise<ApiOrgMember[]>;
}

export interface DashboardEndpoints {
	summary(signal?: AbortSignal): Promise<ApiDashboardSummary>;
}

export interface OrganisationAccessEndpoints {
	listInvitations(signal?: AbortSignal): Promise<ApiOrganisationInvitation[]>;
	invite(
		body: ApiOrganisationInvitationCreateBody,
		signal?: AbortSignal
	): Promise<ApiOrganisationInvitation>;
	revokeInvitation(id: string, signal?: AbortSignal): Promise<ApiOrganisationInvitation>;
	acceptInvitation(
		body: ApiOrganisationInvitationAcceptBody,
		signal?: AbortSignal
	): Promise<ApiOrganisationInvitationAcceptResult>;
	listMembers(signal?: AbortSignal): Promise<ApiOrganisationManagedMember[]>;
	updateMember(
		id: string,
		body: ApiOrganisationMemberPatch,
		signal?: AbortSignal
	): Promise<ApiOrganisationManagedMember>;
	removeMember(id: string, signal?: AbortSignal): Promise<void>;
	transferOwnership(
		id: string,
		signal?: AbortSignal
	): Promise<ApiOrganisationOwnershipTransferResult>;
}

export interface OrganisationConfigEndpoints {
	get(signal?: AbortSignal): Promise<ApiOrganisationConfiguration>;
	update(
		body: ApiOrganisationConfigurationPatch,
		version: number,
		signal?: AbortSignal
	): Promise<ApiOrganisationConfiguration>;
	getBranding(signal?: AbortSignal): Promise<ApiOrganisationBranding>;
	createLogoUploadIntent(
		body: ApiOrganisationLogoUploadIntentBody,
		signal?: AbortSignal
	): Promise<ApiOrganisationLogoUploadIntent>;
	finalizeLogo(
		body: ApiOrganisationLogoFinalizeBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiOrganisationConfiguration>;
	deleteLogo(version: number, signal?: AbortSignal): Promise<ApiOrganisationConfiguration>;
}

export interface OrgInvoiceEmailEndpoints {
	get(signal?: AbortSignal): Promise<ApiOrgInvoiceEmailAccount | null>;
	put(body: ApiOrgInvoiceEmailPutBody, signal?: AbortSignal): Promise<ApiOrgInvoiceEmailAccount>;
	test(signal?: AbortSignal): Promise<ApiOrgInvoiceEmailTestResult>;
	disconnect(signal?: AbortSignal): Promise<void>;
}

export interface OrgAgentEmailEndpoints {
	inbox(view: 'pending' | 'history', offset: number): Promise<AgentInboxPage>;
	message(id: string): Promise<AgentInboxMessage>;
	review(
		id: string,
		version: number,
		action: AgentInboxAction,
		reply?: string
	): Promise<AgentInboxMessage>;
	get(signal?: AbortSignal): Promise<ApiOrgAgentEmailAccount | null>;
	put(body: ApiOrgAgentEmailPutBody, signal?: AbortSignal): Promise<ApiOrgAgentEmailAccount>;
	test(signal?: AbortSignal): Promise<ApiOrgAgentEmailTestResult>;
	sync(signal?: AbortSignal): Promise<ApiOrgAgentEmailSyncResult>;
	listRuns(limit?: number, signal?: AbortSignal): Promise<ApiOrgAgentEmailRun[]>;
	disconnect(signal?: AbortSignal): Promise<void>;
	startOAuth(
		provider: ApiMailboxOAuthProvider,
		signal?: AbortSignal
	): Promise<ApiMailboxOAuthStart>;
	completeOAuth(
		params: { code: string; state: string },
		signal?: AbortSignal
	): Promise<ApiOrgAgentEmailAccount>;
}

export interface TaxRatesEndpoints {
	list(params?: ApiTaxRateListParams, signal?: AbortSignal): Promise<ApiTaxRate[]>;
	create(body: ApiTaxRateCreateBody, signal?: AbortSignal): Promise<ApiTaxRate>;
	update(
		id: string,
		body: ApiTaxRatePatchBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiTaxRate>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export interface ProfilePreferencesEndpoints {
	get(signal?: AbortSignal): Promise<ApiProfilePreferences>;
	update(body: ApiProfilePreferencesPatch, signal?: AbortSignal): Promise<ApiProfilePreferences>;
}

export interface ProductCategoriesEndpoints {
	list(
		params?: ApiProductCategoryListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiProductCategory[]>>;
	create(body: ApiProductCategoryCreateBody, signal?: AbortSignal): Promise<ApiProductCategory>;
}

export interface ProductsEndpoints {
	list(params?: ApiProductListParams, signal?: AbortSignal): Promise<ApiResult<ApiProduct[]>>;
	create(body: ApiProductCreateBody, signal?: AbortSignal): Promise<ApiProduct>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiProduct>>;
	update(
		id: string,
		body: ApiProductUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiProduct>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	adjustStock(
		id: string,
		body: ApiProductAdjustStockBody,
		signal?: AbortSignal
	): Promise<ApiProduct>;
}

export interface QuotesEndpoints {
	list(params?: ApiQuoteListParams, signal?: AbortSignal): Promise<ApiResult<ApiQuote[]>>;
	create(body: ApiQuoteCreateBody, signal?: AbortSignal): Promise<ApiQuoteDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiQuoteDocument>>;
	update(
		id: string,
		body: ApiQuoteUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiQuoteDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	accept(id: string, version: number, signal?: AbortSignal): Promise<ApiQuoteDocument>;
	send(id: string, version: number, signal?: AbortSignal): Promise<ApiQuoteDocument>;
	reject(id: string, version: number, signal?: AbortSignal): Promise<ApiQuoteDocument>;
}

export interface InvoicesEndpoints {
	list(params?: ApiInvoiceListParams, signal?: AbortSignal): Promise<ApiResult<ApiInvoice[]>>;
	create(body: ApiInvoiceCreateBody, signal?: AbortSignal): Promise<ApiInvoiceDocument>;
	/** Primary conversion contract — copies accepted-quote snapshots into a draft invoice. */
	createFromQuote(body: ApiInvoiceFromQuoteBody, signal?: AbortSignal): Promise<ApiInvoiceDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiInvoiceDocument>>;
	update(
		id: string,
		body: ApiInvoiceUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiInvoiceDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	/** Email invoice PDF via org invoice email, then mark sent. */
	send(
		id: string,
		version: number,
		body?: ApiInvoiceSendBody,
		signal?: AbortSignal
	): Promise<ApiInvoiceDocument>;
	/** Status-only draft → sent (no email). Enables payment allocation. */
	markSent(
		id: string,
		version: number,
		body?: ApiInvoiceMarkSentBody,
		signal?: AbortSignal
	): Promise<ApiInvoiceDocument>;
	void(
		id: string,
		body: ApiInvoiceVoidBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiInvoiceDocument>;
}

export interface VendorsEndpoints {
	list(params?: ApiVendorListParams, signal?: AbortSignal): Promise<ApiResult<ApiVendor[]>>;
	create(body: ApiVendorCreateBody, signal?: AbortSignal): Promise<ApiVendor>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiVendor>>;
	update(
		id: string,
		body: ApiVendorUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiVendor>;
}

export interface BillsEndpoints {
	list(params?: ApiBillListParams, signal?: AbortSignal): Promise<ApiResult<ApiBill[]>>;
	create(body: ApiBillCreateBody, signal?: AbortSignal): Promise<ApiBillDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiBillDocument>>;
	update(
		id: string,
		body: ApiBillUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiBillDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	receive(id: string, version: number, signal?: AbortSignal): Promise<ApiBillDocument>;
	void(
		id: string,
		body: ApiBillVoidBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiBillDocument>;
}

export interface ContactsEndpoints {
	list(params?: ApiContactListParams, signal?: AbortSignal): Promise<ApiResult<ApiContact[]>>;
	create(body: ApiContactCreateBody, signal?: AbortSignal): Promise<ApiContact>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiContact>>;
	update(
		id: string,
		body: ApiContactUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiContact>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export interface ClientsEndpoints {
	list(params?: ApiClientListParams, signal?: AbortSignal): Promise<ApiResult<ApiClient[]>>;
	create(body: ApiClientCreateBody, signal?: AbortSignal): Promise<ApiClient>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiClient>>;
	update(
		id: string,
		body: ApiClientUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiClient>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export interface LeadsEndpoints {
	list(params?: ApiLeadListParams, signal?: AbortSignal): Promise<ApiResult<ApiLead[]>>;
	create(body: ApiLeadCreateBody, signal?: AbortSignal): Promise<ApiLead>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiLead>>;
	update(
		id: string,
		body: ApiLeadUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiLead>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	convert(
		id: string,
		body?: ApiLeadConvertBody,
		signal?: AbortSignal
	): Promise<ApiLeadConvertResult>;
}

export interface TasksEndpoints {
	list(params?: ApiTaskListParams, signal?: AbortSignal): Promise<ApiResult<ApiTask[]>>;
	create(body: ApiTaskCreateBody, signal?: AbortSignal): Promise<ApiTask>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiTask>>;
	update(
		id: string,
		body: ApiTaskUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiTask>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export interface NotesEndpoints {
	list(params?: ApiNoteListParams, signal?: AbortSignal): Promise<ApiResult<ApiNoteListItem[]>>;
	create(body?: ApiNoteCreateBody, signal?: AbortSignal): Promise<ApiNote>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiNote>>;
	update(
		id: string,
		body: ApiNoteUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiNote>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export interface MeetingsEndpoints {
	list(params?: ApiMeetingListParams, signal?: AbortSignal): Promise<ApiResult<ApiMeeting[]>>;
	create(body: ApiMeetingCreateBody, signal?: AbortSignal): Promise<ApiMeetingDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiMeetingDocument>>;
	update(
		id: string,
		body: ApiMeetingUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiMeetingDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	/** Attach a finalized document as the meeting transcript (M2). */
	attachTranscript(
		id: string,
		body: ApiMeetingTranscriptAttachBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiMeetingDocument>;
	/** Stub-capable summary generation; returns meeting + proposals when ready (M2). */
	generateSummary(id: string, version: number, signal?: AbortSignal): Promise<ApiMeetingDocument>;
	acceptTaskProposal(
		meetingId: string,
		proposalId: string,
		version: number,
		signal?: AbortSignal
	): Promise<ApiMeetingDocument>;
	dismissTaskProposal(
		meetingId: string,
		proposalId: string,
		version: number,
		signal?: AbortSignal
	): Promise<ApiMeetingDocument>;
}

export interface ProjectsEndpoints {
	list(params?: ApiProjectListParams, signal?: AbortSignal): Promise<ApiResult<ApiProject[]>>;
	create(body: ApiProjectCreateBody, signal?: AbortSignal): Promise<ApiProjectDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiProjectDocument>>;
	update(
		id: string,
		body: ApiProjectUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiProjectDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	createColumn(
		projectId: string,
		body: ApiProjectColumnCreateBody,
		signal?: AbortSignal
	): Promise<ApiProjectColumn>;
	updateColumn(
		projectId: string,
		columnId: string,
		body: ApiProjectColumnUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiProjectColumn>;
	deleteColumn(
		projectId: string,
		columnId: string,
		version: number,
		signal?: AbortSignal
	): Promise<void>;
	createCard(
		projectId: string,
		body: ApiProjectCardCreateBody,
		signal?: AbortSignal
	): Promise<ApiProjectCard>;
	updateCard(
		projectId: string,
		cardId: string,
		body: ApiProjectCardUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiProjectCard>;
	deleteCard(
		projectId: string,
		cardId: string,
		version: number,
		signal?: AbortSignal
	): Promise<void>;
}

export interface RecurringInvoiceSchedulesEndpoints {
	list(
		params?: ApiRecurringInvoiceListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiRecurringInvoiceSchedule[]>>;
	create(
		body: ApiRecurringInvoiceCreateBody,
		signal?: AbortSignal
	): Promise<ApiRecurringInvoiceDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiRecurringInvoiceDocument>>;
	update(
		id: string,
		body: ApiRecurringInvoiceUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiRecurringInvoiceDocument>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	preview(
		body: ApiRecurringInvoicePreviewBody,
		signal?: AbortSignal
	): Promise<ApiRecurringInvoicePreviewResult>;
	listRuns(
		id: string,
		params?: ApiRecurringInvoiceRunListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiRecurringInvoiceRun[]>>;
	getRun(
		scheduleId: string,
		runId: string,
		signal?: AbortSignal
	): Promise<ApiResult<ApiRecurringInvoiceRunDocument>>;
	activate(id: string, version: number, signal?: AbortSignal): Promise<ApiRecurringInvoiceDocument>;
	pause(id: string, version: number, signal?: AbortSignal): Promise<ApiRecurringInvoiceDocument>;
	resume(id: string, version: number, signal?: AbortSignal): Promise<ApiRecurringInvoiceDocument>;
	cancel(id: string, version: number, signal?: AbortSignal): Promise<ApiRecurringInvoiceDocument>;
	runNow(
		id: string,
		version: number,
		signal?: AbortSignal
	): Promise<ApiRecurringInvoiceRunNowResult>;
	retryDelivery(
		scheduleId: string,
		runId: string,
		signal?: AbortSignal
	): Promise<ApiRecurringInvoiceRun>;
}

export interface PaymentsEndpoints {
	list(params?: ApiPaymentListParams, signal?: AbortSignal): Promise<ApiResult<ApiPayment[]>>;
	create(body: ApiPaymentCreateBody, signal?: AbortSignal): Promise<ApiPaymentDocument>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiPaymentDocument>>;
	allocate(
		id: string,
		body: ApiPaymentAllocateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiPaymentDocument>;
	reverse(
		id: string,
		body: ApiPaymentReverseBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiPaymentDocument>;
}

export interface DocumentsEndpoints {
	browse(
		entityType: ApiDocumentEntityType,
		entityId: string,
		params?: ApiDocumentBrowseParams,
		signal?: AbortSignal
	): Promise<ApiDocumentBrowseResult>;
	createFolder(
		entityType: ApiDocumentEntityType,
		entityId: string,
		body: ApiDocumentFolderCreateBody,
		signal?: AbortSignal
	): Promise<ApiDocumentFolderResult>;
	updateFolder(
		folderId: string,
		body: ApiDocumentFolderPatchBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiDocumentFolderResult>;
	deleteFolder(folderId: string, version: number, signal?: AbortSignal): Promise<void>;
	restoreFolder(
		folderId: string,
		version: number,
		signal?: AbortSignal
	): Promise<ApiDocumentFolderResult>;
	createUploadIntent(
		entityType: ApiDocumentEntityType,
		entityId: string,
		body: ApiDocumentUploadIntentBody,
		signal?: AbortSignal
	): Promise<ApiDocumentUploadIntentResult>;
	finalize(
		documentId: string,
		body?: ApiDocumentFinalizeBody,
		signal?: AbortSignal
	): Promise<ApiDocumentResult>;
	download(
		documentId: string,
		options?: AbortSignal | { inline?: boolean; signal?: AbortSignal }
	): Promise<ApiDocumentDownloadResult>;
	rename(
		documentId: string,
		body: ApiDocumentRenameBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiDocumentResult>;
	move(
		documentId: string,
		body: ApiDocumentMoveBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiDocumentLinkResult>;
	delete(documentId: string, version: number, signal?: AbortSignal): Promise<void>;
	restore(documentId: string, version: number, signal?: AbortSignal): Promise<ApiDocumentResult>;
}

export interface MailboxEndpoints {
	get(signal?: AbortSignal): Promise<ApiMailboxAccount | null>;
	put(body: ApiMailboxPutBody, signal?: AbortSignal): Promise<ApiMailboxAccount>;
	updateSyncInterval(
		minutes: number,
		signal?: AbortSignal
	): Promise<ApiMailboxSyncIntervalPatchResult>;
	test(signal?: AbortSignal): Promise<ApiMailboxTestResult>;
	sync(signal?: AbortSignal): Promise<ApiMailboxSyncResult>;
	disconnect(signal?: AbortSignal): Promise<void>;
	startOAuth(
		provider: ApiMailboxOAuthProvider,
		signal?: AbortSignal
	): Promise<ApiMailboxOAuthStart>;
	completeOAuth(
		body: { code: string; state: string },
		signal?: AbortSignal
	): Promise<ApiMailboxAccount>;
}

/** Personal calendar (Google/Microsoft 365 OAuth + CalDAV credentials) — never echoes secrets. */
export interface CalendarEndpoints {
	get(
		signal?: AbortSignal,
		options?: { provider?: ApiCalendarProvider }
	): Promise<ApiCalendarConnection>;
	put(body: ApiCalendarCaldavPutBody, signal?: AbortSignal): Promise<ApiCalendarConnection>;
	test(body?: { password?: string }, signal?: AbortSignal): Promise<ApiCalendarTestResult>;
	startOAuth(
		signal?: AbortSignal,
		options?: { provider?: 'google' | 'microsoft' }
	): Promise<ApiCalendarOAuthStart>;
	completeOAuth(
		body: { code: string; state: string; provider?: 'google' | 'microsoft' },
		signal?: AbortSignal
	): Promise<ApiCalendarConnection>;
	disconnect(options?: { provider?: ApiCalendarProvider; signal?: AbortSignal }): Promise<void>;
}

/** Personal notifications bell — `/api/v1/me/notifications*`. */
export interface NotificationsEndpoints {
	list(
		params?: ApiNotificationListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiUserNotification[]>>;
	unreadCount(signal?: AbortSignal): Promise<ApiNotificationUnreadCount>;
	markRead(id: string, signal?: AbortSignal): Promise<ApiUserNotification>;
}

export interface IntegrationsEndpoints {
	list(signal?: AbortSignal): Promise<ApiAiIntegration[]>;
	connectAi(
		provider: ApiAiProvider,
		body: ApiAiIntegrationConnectBody,
		signal?: AbortSignal
	): Promise<ApiAiIntegration>;
	disconnectAi(provider: ApiAiProvider, signal?: AbortSignal): Promise<void>;
	listAiModels(provider: ApiAiProvider, signal?: AbortSignal): Promise<ApiAiModelsBundle>;
	setAiModel(
		provider: ApiAiProvider,
		body: ApiAiModelUpdateBody,
		signal?: AbortSignal
	): Promise<ApiAiIntegration>;
	getAiPrompts(signal?: AbortSignal): Promise<ApiAiPrompts>;
	updateAiPrompts(body: ApiAiPromptsUpdateBody, signal?: AbortSignal): Promise<ApiAiPrompts>;
}

/** Org API keys — `/api/v1/api-keys` (Owner/Admin; secret reveal-once on create). */
export interface ApiKeysEndpoints {
	list(signal?: AbortSignal): Promise<ApiOrgApiKey[]>;
	create(body: ApiOrgApiKeyCreateBody, signal?: AbortSignal): Promise<ApiOrgApiKeyCreateResult>;
	revoke(id: string, signal?: AbortSignal): Promise<ApiOrgApiKey>;
}

export interface EmailMessagesEndpoints {
	listMine(params?: ApiMyEmailMessageListParams, signal?: AbortSignal): Promise<ApiEmailMessage[]>;
	listForEntity(
		entityType: ApiEntityEmailType,
		entityId: string,
		signal?: AbortSignal
	): Promise<ApiEmailMessage[]>;
	share(
		messageId: string,
		body: ApiEmailMessageShareBody,
		signal?: AbortSignal
	): Promise<ApiEmailMessageShareResult>;
	/** Reply-first SMTP send — requires Idempotency-Key (generated by the client). */
	reply(
		messageId: string,
		body: ApiEmailMessageReplyBody,
		signal?: AbortSignal
	): Promise<ApiEmailMessage>;
	/** New outbound compose on an entity Email tab. */
	sendForEntity(
		entityType: ApiEntityEmailType,
		entityId: string,
		body: ApiEmailMessageComposeBody,
		signal?: AbortSignal
	): Promise<ApiEmailMessage>;
	generateDraft(body: ApiAiSuggestionGenerateBody, signal?: AbortSignal): Promise<ApiAiSuggestion>;
	generateInvoiceChase(
		body: ApiAiInvoiceChaseGenerateBody,
		signal?: AbortSignal
	): Promise<ApiAiSuggestion>;
	generateComposeDraft(
		body: ApiAiComposeGenerateBody,
		signal?: AbortSignal
	): Promise<ApiAiSuggestion>;
	useDraft(
		suggestionId: string,
		acceptedText?: string | null,
		signal?: AbortSignal
	): Promise<ApiAiSuggestion>;
	discardDraft(suggestionId: string, signal?: AbortSignal): Promise<void>;
}

export interface EmailTemplatesEndpoints {
	list(
		params?: ApiEmailTemplateListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiEmailTemplate[]>>;
	create(body: ApiEmailTemplateCreateBody, signal?: AbortSignal): Promise<ApiEmailTemplate>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiEmailTemplate>>;
	update(
		id: string,
		body: ApiEmailTemplateUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiEmailTemplate>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
}

export type TagEntityType = 'contact' | 'lead' | 'client';

export interface TagsEndpoints {
	list(params?: ApiTagListParams, signal?: AbortSignal): Promise<ApiResult<ApiTag[]>>;
	create(body: ApiTagCreateBody, signal?: AbortSignal): Promise<ApiTag>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiTag>>;
	update(
		id: string,
		body: ApiTagUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiTag>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	listForEntity(
		entityType: TagEntityType,
		entityId: string,
		signal?: AbortSignal
	): Promise<ApiResult<ApiEntityTag[]>>;
	replaceForEntity(
		entityType: TagEntityType,
		entityId: string,
		tagIds: string[],
		signal?: AbortSignal
	): Promise<ApiEntityTag[]>;
}

export interface OrgMailboxesEndpoints {
	list(signal?: AbortSignal): Promise<ApiResult<ApiOrgMailbox[]>>;
}

export interface CampaignsEndpoints {
	list(params?: ApiCampaignListParams, signal?: AbortSignal): Promise<ApiResult<ApiCampaign[]>>;
	create(body: ApiCampaignCreateBody, signal?: AbortSignal): Promise<ApiCampaign>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiCampaign>>;
	update(
		id: string,
		body: ApiCampaignUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiCampaign>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	launch(
		id: string,
		version: number,
		options?: { sendImmediately?: boolean },
		signal?: AbortSignal
	): Promise<ApiCampaign>;
	cancel(id: string, version: number, signal?: AbortSignal): Promise<ApiCampaign>;
	resend(id: string, version: number, signal?: AbortSignal): Promise<ApiCampaign>;
	activity(id: string, signal?: AbortSignal): Promise<ApiResult<ApiCampaignEvent[]>>;
	audiencePreview(
		id: string,
		body?: Pick<ApiCampaignUpdateBody, 'tag_ids' | 'entity_types'>,
		signal?: AbortSignal
	): Promise<ApiCampaignAudiencePreview>;
	listRecipients(
		id: string,
		params?: { limit?: number; status?: string },
		signal?: AbortSignal
	): Promise<ApiResult<ApiCampaignRecipient[]>>;
}

export interface PlaybooksEndpoints {
	list(params?: ApiPlaybookListParams, signal?: AbortSignal): Promise<ApiResult<ApiPlaybook[]>>;
	create(body: ApiPlaybookCreateBody, signal?: AbortSignal): Promise<ApiPlaybook>;
	get(id: string, signal?: AbortSignal): Promise<ApiResult<ApiPlaybook>>;
	update(
		id: string,
		body: ApiPlaybookUpdateBody,
		version: number,
		signal?: AbortSignal
	): Promise<ApiPlaybook>;
	delete(id: string, version: number, signal?: AbortSignal): Promise<void>;
	listRuns(
		playbookId: string,
		params?: { limit?: number },
		signal?: AbortSignal
	): Promise<ApiResult<ApiPlaybookRun[]>>;
	startRun(
		playbookId: string,
		body?: ApiPlaybookRunCreateBody,
		signal?: AbortSignal
	): Promise<ApiPlaybookRun>;
}

export interface TimelineEventsEndpoints {
	/** Entity profile rail: `GET …/entities/{type}/{id}/timeline-events`. */
	list(
		entityType: ApiTimelineEntityType,
		entityId: string,
		signal?: AbortSignal
	): Promise<ApiTimelineEvent[]>;
	/** Org-wide Home feed: `GET /api/v1/timeline-events`. */
	list(
		params?: ApiTimelineEventListParams,
		signal?: AbortSignal
	): Promise<ApiResult<ApiTimelineEvent[]>>;
	create(
		entityType: ApiTimelineEntityType,
		entityId: string,
		body: ApiTimelineEventCreateBody,
		signal?: AbortSignal
	): Promise<ApiTimelineEvent>;
	update(
		id: string,
		version: number,
		body: ApiTimelineEventUpdateBody,
		signal?: AbortSignal
	): Promise<ApiTimelineEvent>;
}

export interface AuditEventsEndpoints {
	list(params?: ApiAuditEventListParams, signal?: AbortSignal): Promise<ApiResult<ApiAuditEvent[]>>;
}

export interface AssistantThreadsEndpoints {
	list(limit?: number, signal?: AbortSignal): Promise<ApiAssistantThread[]>;
	create(title?: string, signal?: AbortSignal): Promise<ApiAssistantThread>;
	get(id: string, signal?: AbortSignal): Promise<ApiAssistantThreadDetail>;
	rename(id: string, title: string, signal?: AbortSignal): Promise<ApiAssistantThread>;
	remove(id: string, signal?: AbortSignal): Promise<{ deleted: boolean; id: string }>;
	saveMessages(
		id: string,
		messages: ApiAssistantMessageRecord[],
		title?: string,
		signal?: AbortSignal
	): Promise<{ saved: number }>;
}

export interface AssistantJobsEndpoints {
	list(
		params?: { status?: ApiAssistantJobStatus; limit?: number },
		signal?: AbortSignal
	): Promise<ApiAssistantJobListResponse>;
	create(body: ApiAssistantJobCreateBody, signal?: AbortSignal): Promise<ApiAssistantScheduledJob>;
	get(id: string, signal?: AbortSignal): Promise<ApiAssistantJobDetail>;
	update(
		id: string,
		version: number,
		body: ApiAssistantJobUpdateBody,
		signal?: AbortSignal
	): Promise<ApiAssistantScheduledJob>;
	remove(
		id: string,
		version: number,
		signal?: AbortSignal
	): Promise<{ deleted: boolean; id: string }>;
	runNow(id: string, signal?: AbortSignal): Promise<ApiAssistantJobRunResult>;
}
