<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { getApiV1Client } from '$lib/api/v1/index.js';
	import { isApiClientError } from '$lib/api/v1/errors.js';

	const api = getApiV1Client();
	const settingsHref = resolve('/settings');
	const integrationsHref = resolve('/org/integrations');

	const stateFromUrl = $derived(page.url.searchParams.get('state')?.trim() ?? '');
	const isAgentEmailFlow = $derived(stateFromUrl.startsWith('agent_'));
	const isCalendarFlow = $derived(stateFromUrl.startsWith('cal_ms_'));
	const backHref = $derived(isAgentEmailFlow ? integrationsHref : settingsHref);
	const backLabel = $derived(
		isAgentEmailFlow
			? 'Back to Integrations'
			: isCalendarFlow
				? 'Back to Calendar settings'
				: 'Back to Mail settings'
	);

	let status = $state<'working' | 'error'>('working');
	let message = $state('Connecting account…');

	onMount(() => {
		void (async () => {
			const params = page.url.searchParams;
			const error = params.get('error')?.trim();
			const errorDescription = params.get('error_description')?.trim();
			if (error) {
				status = 'error';
				message =
					errorDescription ||
					error ||
					(isCalendarFlow ? 'Calendar connect was cancelled.' : 'Mailbox connect was cancelled.');
				return;
			}

			const code = params.get('code')?.trim() ?? '';
			const stateParam = params.get('state')?.trim() ?? '';
			if (!code || !stateParam) {
				status = 'error';
				message = 'Missing OAuth code or state — start connect again from settings.';
				return;
			}

			try {
				if (stateParam.startsWith('agent_')) {
					await api.orgAgentEmail.completeOAuth({ code, state: stateParam });
					await goto(integrationsHref, { replaceState: true });
					window.location.hash = 'agent-email';
				} else if (stateParam.startsWith('cal_ms_')) {
					await api.calendar.completeOAuth({
						code,
						state: stateParam,
						provider: 'microsoft'
					});
					await goto(settingsHref, { replaceState: true });
					window.location.hash = 'calendar';
				} else {
					await api.mailbox.completeOAuth({ code, state: stateParam });
					await goto(settingsHref, { replaceState: true });
					window.location.hash = 'mail';
				}
			} catch (err) {
				status = 'error';
				message = isApiClientError(err)
					? err.message
					: isAgentEmailFlow
						? 'Could not finish agent email connect. Try again from Integrations.'
						: isCalendarFlow
							? 'Could not finish calendar connect. Try again from Calendar settings.'
							: 'Could not finish mailbox connect. Try again from Mail settings.';
			}
		})();
	});
</script>

<main class="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
	<div class="max-w-md space-y-3 text-center" data-testid="mailbox-oauth-callback">
		<p class="font-medium">
			{status === 'working'
				? isAgentEmailFlow
					? 'Finishing agent email connect'
					: isCalendarFlow
						? 'Finishing calendar connect'
						: 'Finishing mailbox connect'
				: isCalendarFlow
					? 'Calendar connect failed'
					: 'Mailbox connect failed'}
		</p>
		<p class="text-sm text-muted-foreground" role={status === 'error' ? 'alert' : 'status'}>
			{message}
		</p>
		{#if status === 'error'}
			<a class="text-sm underline" href={backHref}>{backLabel}</a>
		{/if}
	</div>
</main>
