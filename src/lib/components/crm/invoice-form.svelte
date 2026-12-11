<script lang="ts">
	import { untrack } from 'svelte';
	import type { SuperForm } from 'sveltekit-superforms';
	import type {
		InvoiceClientOption,
		InvoiceContactOption,
		InvoiceFormData,
		InvoiceQuoteOption
	} from '$lib/schemas/invoice.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import DateField from './date-field.svelte';
	import DocumentRecipientsField from './document-recipients-field.svelte';
	import { cn } from '$lib/utils.js';

	export interface InvoiceFormProps {
		form: SuperForm<InvoiceFormData>;
		submitLabel?: string;
		clientOptions?: InvoiceClientOption[];
		contactOptions?: InvoiceContactOption[];
		quoteOptions?: InvoiceQuoteOption[];
		/** When true, show accepted-quote convert selector (create drawer). */
		showQuotePrefill?: boolean;
		/** Draft fields are editable; issued invoices are read-only. */
		readonly?: boolean;
		class?: string;
		onValidSubmit?: () => boolean | void | Promise<boolean | void>;
	}

	let {
		form,
		submitLabel = 'Save invoice',
		clientOptions = [],
		contactOptions = [],
		quoteOptions = [],
		showQuotePrefill = false,
		readonly = false,
		class: className,
		onValidSubmit
	}: InvoiceFormProps = $props();

	const formData = untrack(() => form.form);
	const errors = untrack(() => form.errors);
	const enhance = untrack(() => form.enhance);
	const submitting = untrack(() => form.submitting);

	let pendingSubmit = $state(false);
	let submitLock = false;
	const busy = $derived($submitting || pendingSubmit);

	/** Lock party/currency only on create-from-quote prefill — not on quote-linked draft detail. */
	const lockFromQuotePrefill = $derived(showQuotePrefill && Boolean($formData.quoteId));

	const currencyOptions = [
		{ value: 'GBP', label: 'GBP' },
		{ value: 'USD', label: 'USD' },
		{ value: 'EUR', label: 'EUR' }
	] as const;

	const currencyLabel = $derived(
		currencyOptions.find((o) => o.value === $formData.currency)?.label ?? 'Currency'
	);
	const clientLabel = $derived(
		clientOptions.find((o) => o.id === $formData.clientId)?.name ??
			($formData.clientName || 'Select client')
	);
	const useClientSelect = $derived(clientOptions.length > 0);
	const quoteLabel = $derived(
		quoteOptions.find((o) => o.id === $formData.quoteId)?.label ?? 'Blank draft (no quote)'
	);
	const NONE = '__none__';

	$effect(() => {
		const selected = clientOptions.find((o) => o.id === $formData.clientId);
		if (selected && $formData.clientName !== selected.name) {
			$formData.clientName = selected.name;
		}
	});

	$effect(() => {
		const client = $formData.clientId;
		const next = $formData.recipients.filter((row) => {
			const match = contactOptions.find((c) => c.id === row.contactId);
			if (!match) return true;
			if (match.clientId && client && match.clientId !== client) return false;
			return true;
		});
		if (next.length !== $formData.recipients.length) {
			if (next.length > 0 && !next.some((r) => r.isBilling)) {
				next[0] = { ...next[0], isBilling: true };
			}
			$formData.recipients = next;
		}
	});
</script>

<form
	method="POST"
	class={cn('space-y-4', className)}
	data-testid="invoice-form"
	use:enhance={{
		async onUpdate({ form: validated }) {
			if (!validated.valid) return;
			if (submitLock) return false;
			submitLock = true;
			pendingSubmit = true;
			try {
				return await onValidSubmit?.();
			} catch {
				return false;
			} finally {
				submitLock = false;
				pendingSubmit = false;
			}
		}
	}}
>
	{#if showQuotePrefill && quoteOptions.length > 0}
		<div class="space-y-2">
			<Label for="invoice-quote">From accepted quote</Label>
			<Select.Root
				type="single"
				value={$formData.quoteId || NONE}
				onValueChange={(value) => {
					$formData.quoteId = !value || value === NONE ? '' : value;
				}}
				name="quoteId"
				disabled={readonly}
			>
				<Select.Trigger id="invoice-quote" class="w-full">{quoteLabel}</Select.Trigger>
				<Select.Content>
					<Select.Item value={NONE} label="Blank draft (no quote)"
						>Blank draft (no quote)</Select.Item
					>
					{#each quoteOptions as option (option.id)}
						<Select.Item value={option.id} label={option.label}>{option.label}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
			<p class="text-xs text-muted-foreground">
				Converting an accepted quote copies party and line snapshots into a new draft invoice.
			</p>
		</div>
	{/if}

	<div class="space-y-2">
		<Label for="invoice-number">Invoice number</Label>
		<Input
			id="invoice-number"
			name="number"
			bind:value={$formData.number}
			placeholder={showQuotePrefill ? 'Auto-generated if left blank' : 'e.g. INV-0001'}
			disabled={readonly || lockFromQuotePrefill}
			aria-invalid={!!$errors.number}
			data-testid="invoice-number"
		/>
		{#if $errors.number}<p class="text-xs text-destructive">{$errors.number}</p>{/if}
		{#if showQuotePrefill && !lockFromQuotePrefill}
			<p class="text-xs text-muted-foreground">
				Leave blank to auto-allocate the next invoice number.
			</p>
		{:else if !readonly && !lockFromQuotePrefill}
			<p class="text-xs text-muted-foreground">
				Editable while in draft — locks once the invoice is sent.
			</p>
		{/if}
	</div>

	{#if useClientSelect}
		<div class="space-y-2">
			<Label for="invoice-client">Client</Label>
			<Select.Root
				type="single"
				bind:value={$formData.clientId}
				name="clientId"
				disabled={readonly || lockFromQuotePrefill}
			>
				<Select.Trigger id="invoice-client" class="w-full" aria-invalid={!!$errors.clientId}>
					{clientLabel}
				</Select.Trigger>
				<Select.Content>
					{#each clientOptions as option (option.id)}
						<Select.Item value={option.id} label={option.name}>{option.name}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
			{#if $errors.clientId}<p class="text-xs text-destructive">{$errors.clientId}</p>{/if}
		</div>
	{:else}
		<div class="space-y-2">
			<Label for="invoice-client">Client</Label>
			<Input
				id="invoice-client"
				name="clientName"
				bind:value={$formData.clientName}
				placeholder="Northwind"
				aria-invalid={!!$errors.clientName}
				disabled={readonly}
			/>
			{#if $errors.clientName}<p class="text-xs text-destructive">{$errors.clientName}</p>{/if}
			{#if $errors.clientId}<p class="text-xs text-destructive">{$errors.clientId}</p>{/if}
		</div>
	{/if}

	{#if !lockFromQuotePrefill}
		<DocumentRecipientsField
			recipients={$formData.recipients}
			{contactOptions}
			clientId={$formData.clientId}
			disabled={readonly}
			onRecipientsChange={(next) => {
				$formData.recipients = next;
			}}
		/>
		{#if $errors.recipients}
			<p class="text-xs text-destructive">{$errors.recipients}</p>
		{/if}
	{:else}
		<p class="text-xs text-muted-foreground">
			Recipients copy from the quote on convert — edit them on the draft after create.
		</p>
	{/if}

	<div class="grid gap-4 sm:grid-cols-2">
		<div class="space-y-2">
			<Label for="invoice-currency">Currency</Label>
			<Select.Root
				type="single"
				bind:value={$formData.currency}
				name="currency"
				disabled={readonly || lockFromQuotePrefill}
			>
				<Select.Trigger id="invoice-currency" class="w-full">{currencyLabel}</Select.Trigger>
				<Select.Content>
					{#each currencyOptions as option (option.value)}
						<Select.Item value={option.value} label={option.label}>{option.label}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
		</div>
		<div class="space-y-2">
			<Label for="invoice-po">PO number</Label>
			<Input
				id="invoice-po"
				name="purchaseOrderNumber"
				bind:value={$formData.purchaseOrderNumber}
				placeholder="Optional"
				disabled={readonly}
			/>
		</div>
	</div>

	<div class="space-y-2">
		<Label for="invoice-discount">Discount</Label>
		<Input
			id="invoice-discount"
			name="discount"
			bind:value={$formData.discount}
			placeholder="0.00"
			disabled={readonly}
			aria-invalid={!!$errors.discount}
			data-testid="invoice-discount"
		/>
		{#if $errors.discount}<p class="text-xs text-destructive">{$errors.discount}</p>{/if}
		<p class="text-xs text-muted-foreground">Fixed amount off the subtotal before tax rollup.</p>
	</div>

	<div class="grid gap-4 sm:grid-cols-2">
		<div class="space-y-2">
			<Label for="invoice-issue">Issue on</Label>
			<DateField
				id="invoice-issue"
				name="issueOn"
				bind:value={$formData.issueOn}
				disabled={readonly}
				{readonly}
			/>
			{#if $errors.issueOn}<p class="text-xs text-destructive">{$errors.issueOn}</p>{/if}
		</div>
		<div class="space-y-2">
			<Label for="invoice-due">Due on</Label>
			<DateField
				id="invoice-due"
				name="dueOn"
				bind:value={$formData.dueOn}
				disabled={readonly}
				{readonly}
				min={$formData.issueOn}
				presets={['today', 'plus7', 'endOfMonth']}
			/>
			{#if $errors.dueOn}<p class="text-xs text-destructive">{$errors.dueOn}</p>{/if}
		</div>
	</div>

	{#if !readonly}
		<Button type="submit" disabled={busy}>{submitLabel}</Button>
	{/if}
</form>
