<script lang="ts">
	import { get } from 'svelte/store';
	import { defaults, superForm } from 'sveltekit-superforms';
	import { zod4 } from 'sveltekit-superforms/adapters';
	import {
		emptyOrgAgentEmailFormData,
		orgAgentEmailFormSchema,
		toOrgAgentEmailPutBody
	} from '$lib/schemas/org-agent-email.js';
	import {
		emptyOrgInvoiceEmailFormData,
		orgInvoiceEmailFormSchema,
		toOrgInvoiceEmailPutBody
	} from '$lib/schemas/org-invoice-email.js';
	import OrgIntegrationsPage from './org-integrations-page.svelte';

	let {
		onAgentSave,
		onInvoiceSave
	}: {
		onAgentSave: (body: ReturnType<typeof toOrgAgentEmailPutBody>) => void;
		onInvoiceSave: (body: ReturnType<typeof toOrgInvoiceEmailPutBody>) => void;
	} = $props();

	const options = { SPA: true, applyAction: false, resetForm: false } as const;
	const agentSchema = zod4(orgAgentEmailFormSchema);
	const agentEmailForm = superForm(
		defaults(
			{
				...emptyOrgAgentEmailFormData('outlook'),
				emailAddress: 'assistant@org.test',
				smtpUsername: 'assistant@org.test'
			},
			agentSchema
		),
		{ ...options, validators: agentSchema }
	);
	const invoiceSchema = zod4(orgInvoiceEmailFormSchema);
	const invoiceEmailForm = superForm(
		defaults(
			{
				...emptyOrgInvoiceEmailFormData('gmail'),
				fromAddress: 'accounts@org.test',
				username: 'accounts@org.test'
			},
			invoiceSchema
		),
		{ ...options, validators: invoiceSchema }
	);
</script>

<OrgIntegrationsPage
	orgName="Example"
	navGroups={[]}
	role="owner"
	integrations={[]}
	{agentEmailForm}
	{invoiceEmailForm}
	onAgentEmailSubmit={() => onAgentSave(toOrgAgentEmailPutBody(get(agentEmailForm.form)))}
	onInvoiceEmailSubmit={() => onInvoiceSave(toOrgInvoiceEmailPutBody(get(invoiceEmailForm.form)))}
/>
