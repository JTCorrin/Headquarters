<script lang="ts">
	import { resolve } from '$app/paths';
	export interface InvoiceNumberLinkProps {
		id: string;
		number: string;
		client?: string;
	}

	let { id, number, client }: InvoiceNumberLinkProps = $props();
</script>

<a href={resolve(`/invoices/${id}`)} class="hover:underline">{number}</a>
{#if client && client !== '—'}
	<span class="block max-w-36 truncate text-xs text-muted-foreground md:hidden" title={client}
		>{client}</span
	>
{/if}
