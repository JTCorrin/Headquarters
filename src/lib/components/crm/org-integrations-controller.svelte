<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { get } from 'svelte/store';
	import { defaults, superForm } from 'sveltekit-superforms';
	import { zod4 } from 'sveltekit-superforms/adapters';
	import type { ApiV1Client } from '$lib/api/v1/client.js';
	import { isApiClientError, userMessage } from '$lib/api/v1/errors.js';
	import {
		roleFromMemberships,
		toAiIntegrationResource,
		toOrgMembershipSummary
	} from '$lib/api/v1/mappers.js';
	import type {
		ApiOrgAgentEmailAccount,
		ApiOrgAgentEmailRun,
		ApiOrgInvoiceEmailAccount
	} from '$lib/api/v1/types.js';
	import { appNavGroups } from '$lib/org/nav.js';
	import type { OrgSession } from '$lib/org/session.svelte.js';
	import {
		aiPromptKeys,
		aiProviders,
		DEFAULT_AI_PROMPTS,
		type AiIntegrationResource,
		type AiModelOption,
		type AiPromptKey,
		type AiProvider
	} from '$lib/schemas/integration.js';
	import { canAccessOrgConfigRoutes, type MembershipRole } from '$lib/schemas/organisation.js';
	import {
		canMutateAgentEmail,
		emptyOrgAgentEmailFormData,
		orgAgentEmailFormFromResource,
		orgAgentEmailFormSchema,
		toOrgAgentEmailPutBody,
		type OrgAgentEmailAccountResource,
		type OrgAgentEmailActionFeedback,
		type OrgAgentEmailRunResource
	} from '$lib/schemas/org-agent-email.js';
	import {
		DEFAULT_COPY_BODY,
		DEFAULT_COPY_SUBJECT,
		emptyOrgInvoiceEmailFormData,
		orgInvoiceEmailFormFromResource,
		orgInvoiceEmailFormSchema,
		toOrgInvoiceEmailPutBody,
		type OrgInvoiceEmailAccountResource,
		type OrgInvoiceEmailTestFeedback
	} from '$lib/schemas/org-invoice-email.js';
	import type { ResourceViewState } from './resource-state-banner.svelte';
	import AppShell from './app-shell.svelte';
	import OrgIntegrationsPage, { type AiModelCatalogs } from './org-integrations-page.svelte';

	export interface OrgIntegrationsControllerProps {
		api: ApiV1Client;
		session: OrgSession;
		onMissingOrg?: () => void;
		onSwitchNavigate?: (orgId: string) => void;
		onLogout?: () => void | Promise<void>;
		class?: string;
	}

	let {
		api,
		session,
		onMissingOrg,
		onSwitchNavigate,
		onLogout,
		class: className
	}: OrgIntegrationsControllerProps = $props();

	let viewState = $state<ResourceViewState>({ kind: 'loading' });
	let integrations = $state<AiIntegrationResource[]>([]);
	let modelCatalogs = $state<AiModelCatalogs>({});
	let modelsBusy = $state<AiProvider | null>(null);
	let modelError = $state<string | null>(null);
	let prompts = $state<Record<AiPromptKey, string>>({ ...DEFAULT_AI_PROMPTS });
	let promptDefaults = $state<Record<AiPromptKey, string>>({ ...DEFAULT_AI_PROMPTS });
	let promptsBusy = $state(false);
	let promptsError = $state<string | null>(null);
	let connectError = $state<string | null>(null);
	let agentEmailAccount = $state<OrgAgentEmailAccountResource | null>(null);
	let agentEmailRuns = $state<OrgAgentEmailRunResource[]>([]);
	let invoiceEmailAccount = $state<OrgInvoiceEmailAccountResource | null>(null);
	let switchError = $state<string | null>(null);
	let createError = $state<string | null>(null);
	let busy = $state(false);

	const agentEmailForm = superForm(
		defaults(emptyOrgAgentEmailFormData('custom'), zod4(orgAgentEmailFormSchema)),
		{
			validators: zod4(orgAgentEmailFormSchema),
			SPA: true,
			warnings: { duplicateId: false },
			applyAction: false,
			resetForm: false
		}
	);

	const invoiceEmailForm = superForm(
		defaults(emptyOrgInvoiceEmailFormData('custom'), zod4(orgInvoiceEmailFormSchema)),
		{
			validators: zod4(orgInvoiceEmailFormSchema),
			SPA: true,
			warnings: { duplicateId: false },
			applyAction: false,
			resetForm: false
		}
	);

	const role = $derived(
		(roleFromMemberships(session.memberships, session.selectedOrgId) ?? 'member') as MembershipRole
	);
	const orgName = $derived(
		session.memberships.find((m) => m.org_id === session.selectedOrgId)?.org_name ?? 'Organisation'
	);
	const navGroups = $derived(appNavGroups('Integrations', role));
	const currentOrgId = $derived(session.selectedOrgId ?? '');

	interface RequestEpoch {
		orgId: string | null;
		generation: number;
	}

	const liveEpoch: RequestEpoch = {
		orgId: null,
		generation: -1
	};

	$effect(() => {
		liveEpoch.orgId = session.selectedOrgId;
		liveEpoch.generation = session.cacheGeneration;
	});

	function captureEpoch(): RequestEpoch {
		return { orgId: liveEpoch.orgId, generation: liveEpoch.generation };
	}

	function isStale(epoch: RequestEpoch): boolean {
		return epoch.orgId !== liveEpoch.orgId || epoch.generation !== liveEpoch.generation;
	}

	function toOrgAgentEmailAccountResource(
		account: ApiOrgAgentEmailAccount
	): OrgAgentEmailAccountResource {
		return { ...account };
	}

	function toOrgAgentEmailRunResource(run: ApiOrgAgentEmailRun): OrgAgentEmailRunResource {
		return { ...run };
	}

	function applyAgentEmailFormFromServer(account: OrgAgentEmailAccountResource | null) {
		agentEmailForm.form.set(orgAgentEmailFormFromResource(account));
		agentEmailForm.errors.clear();
	}

	function toOrgInvoiceEmailAccountResource(
		account: ApiOrgInvoiceEmailAccount
	): OrgInvoiceEmailAccountResource {
		return {
			id: account.id,
			org_id: account.org_id,
			from_address: account.from_address,
			from_name: account.from_name,
			reply_to: account.reply_to,
			smtp_host: account.smtp_host,
			smtp_port: account.smtp_port,
			smtp_security: account.smtp_security,
			username: account.username,
			status: account.status,
			subject_template: account.subject_template,
			body_template: account.body_template,
			copy_enabled: account.copy_enabled === true,
			copy_recipients: Array.isArray(account.copy_recipients) ? account.copy_recipients : [],
			copy_subject_template: account.copy_subject_template ?? DEFAULT_COPY_SUBJECT,
			copy_body_template: account.copy_body_template ?? DEFAULT_COPY_BODY,
			credentials_configured: account.credentials_configured,
			credentials_updated_at: account.credentials_updated_at,
			last_tested_at: account.last_tested_at,
			last_error_code: account.last_error_code,
			last_error_message: account.last_error_message,
			version: account.version
		};
	}

	function applyInvoiceEmailFormFromServer(account: OrgInvoiceEmailAccountResource | null) {
		invoiceEmailForm.form.set(
			account ? orgInvoiceEmailFormFromResource(account) : emptyOrgInvoiceEmailFormData('custom')
		);
	}

	function emptyIntegrations(): AiIntegrationResource[] {
		return aiProviders.map((provider) => ({
			provider,
			credentials_configured: false,
			status: 'disconnected' as const,
			selected_model: null,
			last_verified_at: null,
			last_error_code: null
		}));
	}

	async function refreshModelsFor(
		provider: AiProvider,
		epoch: RequestEpoch
	): Promise<AiModelOption[]> {
		modelsBusy = provider;
		modelError = null;
		try {
			const bundle = await api.integrations.listAiModels(provider);
			if (isStale(epoch)) return [];
			const models = bundle.models ?? [];
			modelCatalogs = { ...modelCatalogs, [provider]: models };
			if (bundle.selected_model) {
				integrations = integrations.map((item) =>
					item.provider === provider ? { ...item, selected_model: bundle.selected_model } : item
				);
			}
			return models;
		} catch (error) {
			if (!isStale(epoch)) {
				modelError = userMessage(error, 'Could not load models for this provider.');
			}
			return [];
		} finally {
			if (modelsBusy === provider) modelsBusy = null;
		}
	}

	async function loadConnectedModelCatalogs(
		rows: AiIntegrationResource[],
		epoch: RequestEpoch
	): Promise<void> {
		const connected = rows.filter(
			(item) => item.credentials_configured && item.status === 'connected'
		);
		await Promise.all(connected.map((item) => refreshModelsFor(item.provider, epoch)));
	}

	async function loadAll() {
		if (!session.selectedOrgId) {
			onMissingOrg?.();
			viewState = {
				kind: 'forbidden',
				message: 'Select an organisation before opening integrations.'
			};
			return;
		}

		const epoch = captureEpoch();
		viewState = { kind: 'loading' };
		connectError = null;
		modelError = null;
		try {
			if (session.memberships.length === 0) {
				const rows = await api.organisations.list();
				if (isStale(epoch)) return;
				session.setMemberships(rows.map(toOrgMembershipSummary));
			}

			const currentRole = (roleFromMemberships(session.memberships, session.selectedOrgId) ??
				'member') as MembershipRole;
			const canViewPage = canAccessOrgConfigRoutes(currentRole) || canMutateAgentEmail(currentRole);
			if (!canViewPage) {
				viewState = {
					kind: 'forbidden',
					message: 'Organisation Integrations are available to Owners and Admins only.'
				};
				return;
			}

			const [rows, promptBundle, invoiceEmail, agentEmail, agentRuns] = await Promise.all([
				api.integrations.list(),
				api.integrations.getAiPrompts(),
				api.orgInvoiceEmail.get(),
				api.orgAgentEmail.get(),
				canMutateAgentEmail(currentRole) ? api.orgAgentEmail.listRuns(20) : Promise.resolve([])
			]);
			if (isStale(epoch)) return;
			const mapped = rows.map(toAiIntegrationResource);
			integrations = aiProviders.map(
				(provider) =>
					mapped.find((item) => item.provider === provider) ?? {
						provider,
						credentials_configured: false,
						status: 'disconnected' as const,
						selected_model: null,
						last_verified_at: null,
						last_error_code: null
					}
			);
			promptDefaults = { ...DEFAULT_AI_PROMPTS, ...promptBundle.defaults };
			prompts = { ...promptDefaults, ...promptBundle.effective };
			promptsError = null;
			agentEmailAccount = agentEmail ? toOrgAgentEmailAccountResource(agentEmail) : null;
			agentEmailRuns = agentRuns.map(toOrgAgentEmailRunResource);
			applyAgentEmailFormFromServer(agentEmailAccount);
			invoiceEmailAccount = invoiceEmail ? toOrgInvoiceEmailAccountResource(invoiceEmail) : null;
			applyInvoiceEmailFormFromServer(invoiceEmailAccount);
			viewState = { kind: 'ready' };
			if (canAccessOrgConfigRoutes(currentRole)) {
				void loadConnectedModelCatalogs(integrations, epoch);
			}
		} catch (error) {
			if (isStale(epoch)) return;
			if (isApiClientError(error) && (error.status === 404 || error.code === 'NOT_FOUND')) {
				integrations = emptyIntegrations();
				modelCatalogs = {};
				invoiceEmailAccount = null;
				applyInvoiceEmailFormFromServer(null);
				viewState = { kind: 'ready' };
				return;
			}
			if (isApiClientError(error) && error.isForbidden) {
				viewState = { kind: 'forbidden', message: userMessage(error, 'Forbidden') };
				return;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not load integrations.')
			};
		}
	}

	async function onConnect(provider: AiProvider, apiKey: string): Promise<boolean> {
		const epoch = captureEpoch();
		connectError = null;
		try {
			const updated = await api.integrations.connectAi(provider, { api_key: apiKey });
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			const resource = toAiIntegrationResource(updated);
			integrations = integrations.map((item) => (item.provider === provider ? resource : item));
			void refreshModelsFor(provider, epoch);
			return true;
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			connectError = userMessage(error, 'Could not connect provider.');
			return false;
		}
	}

	async function onDisconnect(provider: AiProvider): Promise<boolean> {
		const epoch = captureEpoch();
		try {
			await api.integrations.disconnectAi(provider);
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			integrations = integrations.map((item) =>
				item.provider === provider
					? {
							provider,
							credentials_configured: false,
							status: 'disconnected',
							selected_model: null,
							last_verified_at: null,
							last_error_code: null
						}
					: item
			);
			const nextCatalogs = { ...modelCatalogs };
			delete nextCatalogs[provider];
			modelCatalogs = nextCatalogs;
			return true;
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not disconnect provider.')
			};
			return false;
		}
	}

	async function onSelectModel(provider: AiProvider, model: string): Promise<boolean> {
		const epoch = captureEpoch();
		modelError = null;
		try {
			const updated = await api.integrations.setAiModel(provider, { model });
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			const resource = toAiIntegrationResource(updated);
			integrations = integrations.map((item) => (item.provider === provider ? resource : item));
			return true;
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			modelError = userMessage(error, 'Could not save model selection.');
			return false;
		}
	}

	async function onSavePrompts(next: Record<AiPromptKey, string>): Promise<boolean> {
		const epoch = captureEpoch();
		promptsBusy = true;
		promptsError = null;
		try {
			const body: Partial<Record<AiPromptKey, string | null>> = {};
			for (const key of aiPromptKeys) {
				const value = next[key]?.trim() ?? '';
				const fallback = promptDefaults[key] ?? DEFAULT_AI_PROMPTS[key];
				body[key] = value === '' || value === fallback.trim() ? null : next[key];
			}
			const updated = await api.integrations.updateAiPrompts(body);
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			promptDefaults = { ...DEFAULT_AI_PROMPTS, ...updated.defaults };
			prompts = { ...promptDefaults, ...updated.effective };
			return true;
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			promptsError = userMessage(error, 'Could not save AI prompts.');
			return false;
		} finally {
			promptsBusy = false;
		}
	}

	async function onInvoiceEmailSubmit(): Promise<boolean | void> {
		const epoch = captureEpoch();
		try {
			const updated = await api.orgInvoiceEmail.put(
				toOrgInvoiceEmailPutBody(get(invoiceEmailForm.form))
			);
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			invoiceEmailAccount = toOrgInvoiceEmailAccountResource(updated);
			applyInvoiceEmailFormFromServer(invoiceEmailAccount);
			viewState = { kind: 'ready' };
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not save invoice email settings.')
			};
			return false;
		}
	}

	async function onInvoiceEmailTest(): Promise<OrgInvoiceEmailTestFeedback | false> {
		const epoch = captureEpoch();
		try {
			const result = await api.orgInvoiceEmail.test();
			if (isStale(epoch)) return false;
			if (!result.ok) {
				return {
					ok: false,
					message: result.message?.trim() || result.error_code || 'Invoice email test failed.'
				};
			}
			void loadAll();
			return {
				ok: true,
				message: result.message?.trim() || 'Connection successful.'
			};
		} catch (error) {
			if (isStale(epoch)) return false;
			return {
				ok: false,
				message: userMessage(error, 'Invoice email test failed.')
			};
		}
	}

	async function onInvoiceEmailDisconnect(): Promise<boolean | void> {
		const epoch = captureEpoch();
		try {
			await api.orgInvoiceEmail.disconnect();
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			invoiceEmailAccount = null;
			applyInvoiceEmailFormFromServer(null);
			viewState = { kind: 'ready' };
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not disconnect invoice email.')
			};
			return false;
		}
	}

	async function onAgentEmailSubmit(): Promise<boolean | void> {
		const epoch = captureEpoch();
		const values = get(agentEmailForm.form);
		if (!agentEmailAccount?.smtp_credentials_configured && values.smtpPassword.length === 0) {
			agentEmailForm.errors.update((current) => ({
				...current,
				smtpPassword: ['SMTP password is required when connecting agent email']
			}));
			return false;
		}
		try {
			const saved = await api.orgAgentEmail.put(toOrgAgentEmailPutBody(values));
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			agentEmailAccount = toOrgAgentEmailAccountResource(saved);
			applyAgentEmailFormFromServer(agentEmailAccount);
			viewState = { kind: 'ready' };
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not save agent email settings.')
			};
			return false;
		}
	}

	async function onAgentEmailTest(): Promise<OrgAgentEmailActionFeedback | false> {
		const epoch = captureEpoch();
		try {
			const result = await api.orgAgentEmail.test();
			if (isStale(epoch)) return false;
			if (result.account) {
				agentEmailAccount = toOrgAgentEmailAccountResource(result.account);
			} else {
				void loadAll();
			}
			return {
				ok: result.ok,
				message:
					result.message?.trim() ||
					result.error_code ||
					(result.ok ? 'Connection verified.' : 'Agent email test failed.')
			};
		} catch (error) {
			if (isStale(epoch)) return false;
			return {
				ok: false,
				message: userMessage(error, 'Agent email test failed.')
			};
		}
	}

	async function onAgentEmailSync(): Promise<OrgAgentEmailActionFeedback | false> {
		const epoch = captureEpoch();
		try {
			const result = await api.orgAgentEmail.sync();
			if (isStale(epoch)) return false;
			const runs = await api.orgAgentEmail.listRuns(20);
			if (!isStale(epoch)) {
				agentEmailRuns = runs.map(toOrgAgentEmailRunResource);
			}
			if (result.error_message || result.error_code) {
				return {
					ok: false,
					message: result.error_message || `Sync failed (${result.error_code}).`
				};
			}
			return {
				ok: true,
				message: `Checked inbox: ${result.scanned} scanned, ${result.replied} replied, ${result.pending_review ?? 0} pending review, ${result.ignored} ignored.`
			};
		} catch (error) {
			if (isStale(epoch)) return false;
			return {
				ok: false,
				message: userMessage(error, 'Could not sync agent inbox.')
			};
		}
	}

	async function onAgentEmailDisconnect(): Promise<boolean | void> {
		const epoch = captureEpoch();
		try {
			await api.orgAgentEmail.disconnect();
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			agentEmailAccount = null;
			agentEmailRuns = [];
			applyAgentEmailFormFromServer(null);
			viewState = { kind: 'ready' };
		} catch (error) {
			if (isStale(epoch)) {
				void loadAll();
				return false;
			}
			viewState = {
				kind: 'validation',
				message: userMessage(error, 'Could not disconnect agent email.')
			};
			return false;
		}
	}

	async function onAgentEmailOAuthConnect(
		provider: 'microsoft' | 'google'
	): Promise<OrgAgentEmailActionFeedback | false> {
		const epoch = captureEpoch();
		try {
			const result = await api.orgAgentEmail.startOAuth(provider);
			if (isStale(epoch)) return false;
			window.location.assign(result.url);
			return {
				ok: true,
				message: `Redirecting to ${provider === 'microsoft' ? 'Microsoft 365' : 'Google'}…`
			};
		} catch (error) {
			if (isStale(epoch)) return false;
			return {
				ok: false,
				message: userMessage(
					error,
					`Could not start ${provider === 'microsoft' ? 'Microsoft' : 'Google'} sign-in.`
				)
			};
		}
	}

	function onSwitchOrg(orgId: string) {
		switchError = null;
		busy = true;
		integrations = [];
		agentEmailAccount = null;
		agentEmailRuns = [];
		applyAgentEmailFormFromServer(null);
		invoiceEmailAccount = null;
		applyInvoiceEmailFormFromServer(null);
		viewState = { kind: 'loading' };
		session.selectOrg(orgId);
		onSwitchNavigate?.(orgId);
		busy = false;
	}

	$effect(() => {
		void session.selectedOrgId;
		void session.cacheGeneration;
		untrack(() => void loadAll());
	});
</script>

{#if currentOrgId}
	<div class={className} data-testid="org-integrations-controller">
		<AppShell
			{currentOrgId}
			memberships={session.memberships}
			{orgName}
			{navGroups}
			{switchError}
			{busy}
			{createError}
			{onSwitchOrg}
			{onLogout}
		>
			{#if !canAccessOrgConfigRoutes(role) && !canMutateAgentEmail(role)}
				<div class="space-y-3 p-6" data-testid="org-integrations-forbidden">
					<p class="text-sm text-destructive" role="alert">
						Organisation Integrations are available to Owners and Admins only.
					</p>
					<a class="text-sm font-medium underline underline-offset-2" href={resolve('/settings')}
						>Open My settings</a
					>
				</div>
			{:else}
				<OrgIntegrationsPage
					{orgName}
					{navGroups}
					{role}
					{integrations}
					{modelCatalogs}
					{modelsBusy}
					{modelError}
					{prompts}
					{promptDefaults}
					{promptsBusy}
					{promptsError}
					{agentEmailAccount}
					{agentEmailForm}
					{agentEmailRuns}
					{invoiceEmailAccount}
					{invoiceEmailForm}
					{viewState}
					{connectError}
					onReload={loadAll}
					{onConnect}
					{onDisconnect}
					{onSelectModel}
					{onSavePrompts}
					{onAgentEmailSubmit}
					{onAgentEmailTest}
					{onAgentEmailSync}
					{onAgentEmailDisconnect}
					{onAgentEmailOAuthConnect}
					{onInvoiceEmailSubmit}
					{onInvoiceEmailTest}
					{onInvoiceEmailDisconnect}
					showNav={false}
				/>
			{/if}
		</AppShell>
	</div>
{:else}
	<div class="p-6" data-testid="org-integrations-controller">
		<p class="text-sm text-destructive" role="alert">
			Select an organisation before opening integrations.
		</p>
	</div>
{/if}
