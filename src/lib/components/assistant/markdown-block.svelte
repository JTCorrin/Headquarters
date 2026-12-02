<script lang="ts">
	import DOMPurify from 'isomorphic-dompurify';
	import { marked } from 'marked';
	import { cn } from '$lib/utils.js';

	let {
		content,
		class: className
	}: {
		content: string;
		class?: string;
	} = $props();

	const html = $derived.by(() => {
		const raw = marked.parse(content, { async: false, gfm: true, breaks: true });
		return DOMPurify.sanitize(typeof raw === 'string' ? raw : '', {
			USE_PROFILES: { html: true }
		});
	});
</script>

<div
	class={cn(
		'prose prose-sm max-w-none text-foreground dark:prose-invert prose-headings:mt-3 prose-headings:mb-1.5 prose-headings:font-semibold prose-p:my-1.5 prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:before:content-none prose-code:after:content-none prose-pre:rounded-xl prose-ol:my-1.5 prose-ul:my-1.5 prose-li:my-0.5',
		className
	)}
>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html html}
</div>
