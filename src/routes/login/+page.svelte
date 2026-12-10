<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { env as publicEnv } from '$env/dynamic/public';
	import { get } from 'svelte/store';
	import { defaults, superForm } from 'sveltekit-superforms';
	import { zod4 } from 'sveltekit-superforms/adapters';
	import {
		authCallbackUrl,
		getAuthSession,
		readPublicAuthConfig,
		safeNextPath
	} from '$lib/auth/index.js';
	import AuthCredentialsForm from '$lib/components/crm/auth-credentials-form.svelte';
	import AuthProviderOptions from '$lib/components/crm/auth-provider-options.svelte';
	import PageHeader from '$lib/components/crm/page-header.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import { authCredentialsSchema, authMagicLinkSchema } from '$lib/schemas/auth.js';

	const auth = getAuthSession();
	const authConfig = $derived(readPublicAuthConfig(publicEnv));
	let formError = $state<string | null>(null);
	let preferMagicLink = $state(false);
	let magicEmail = $state('');
	let magicPending = $state(false);
	const next = $derived(safeNextPath(page.url.searchParams.get('next')));
	const nextQuery = $derived(next === '/' ? '' : `?next=${encodeURIComponent(next)}`);
	const invitedLogin = $derived(next.startsWith('/invite/accept'));
	const callbackError = $derived(page.url.searchParams.get('error'));
	const displayedError = $derived(formError ?? callbackError);
	const showingMagicLink = $derived(
		!authConfig.allowPassword || (authConfig.allowMagicLink && preferMagicLink)
	);

	const credentialsForm = superForm(
		defaults({ displayName: '', email: '', password: '' }, zod4(authCredentialsSchema)),
		{
			validators: zod4(authCredentialsSchema),
			SPA: true,
			warnings: { duplicateId: false },
			applyAction: false,
			resetForm: false
		}
	);

	async function handleSubmit(): Promise<boolean> {
		formError = null;
		const data = get(credentialsForm.form);
		const destination = next;
		const result = await auth.signIn(data.email, data.password);
		if (result.error) {
			formError = result.error;
			return false;
		}
		// Soft goto raced AuthSessionLayout's overlay and left login stacked under the
		// app until refresh. Full assign (like logout) remounts cleanly; do not await
		// tick() then soft goto — that flushes the gate and destroys this page mid-callback.
		window.location.assign(resolve(destination as '/'));
		return true;
	}

	async function handleMagicLinkSubmit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		formError = null;
		const parsed = authMagicLinkSchema.safeParse({ email: magicEmail });
		if (!parsed.success) {
			formError = parsed.error.issues[0]?.message ?? 'Enter a valid email';
			return;
		}
		magicPending = true;
		try {
			const email = parsed.data.email;
			const result = await auth.signInWithMagicLink(
				email,
				authCallbackUrl(window.location.origin, next),
				{ shouldCreateUser: authConfig.allowSignups }
			);
			if (result.error) {
				formError = result.error;
				return;
			}
			const query = `mode=magic_link&email=${encodeURIComponent(email)}${
				next === '/' ? '' : `&next=${encodeURIComponent(next)}`
			}`;
			await goto(resolve(`/check-email?${query}`), { replaceState: true });
		} finally {
			magicPending = false;
		}
	}
</script>

<div class="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center gap-6 p-6">
	<PageHeader
		title="Sign in"
		description={invitedLogin
			? 'Sign in with the email that received the invitation, then you’ll return to accept it.'
			: showingMagicLink
				? 'We’ll email you a one-click sign-in link for Headquarters.'
				: 'Email and password for Headquarters.'}
	/>
	<Card.Root>
		<Card.Header>
			<Card.Title>{invitedLogin ? 'Continue to your invitation' : 'Welcome back'}</Card.Title>
			<Card.Description>
				{#if invitedLogin}
					Use the exact verified email the invite was sent to.
				{:else if showingMagicLink}
					{authConfig.allowSignups
						? 'Enter your email address to receive a sign-in link.'
						: 'Enter your invited email address to receive a sign-in link.'}
				{:else}
					Use the account you created during signup.
				{/if}
			</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-4">
			{#if showingMagicLink}
				<form class="space-y-4" onsubmit={handleMagicLinkSubmit} data-testid="auth-magic-link-form">
					{#if displayedError}
						<p class="text-sm text-destructive" role="alert" data-testid="auth-error">
							{displayedError}
						</p>
					{/if}
					<div class="space-y-2">
						<Label for="auth-magic-email">Email</Label>
						<Input
							id="auth-magic-email"
							name="email"
							type="email"
							autocomplete="email"
							required
							disabled={magicPending}
							bind:value={magicEmail}
						/>
					</div>
					<Button
						type="submit"
						class="w-full"
						disabled={magicPending}
						data-testid="auth-magic-link-submit"
					>
						{magicPending ? 'Sending link…' : 'Send magic link'}
					</Button>
				</form>
				{#if authConfig.allowPassword}
					<div class="flex items-center gap-3" aria-hidden="true">
						<Separator class="flex-1" />
						<span class="text-xs text-muted-foreground uppercase">or</span>
						<Separator class="flex-1" />
					</div>
					<Button
						type="button"
						variant="outline"
						class="w-full"
						onclick={() => {
							formError = null;
							preferMagicLink = false;
						}}
						data-testid="auth-switch-password"
					>
						Sign in with password
					</Button>
				{/if}
			{:else}
				<AuthCredentialsForm
					form={credentialsForm}
					submitLabel="Sign in"
					errorMessage={displayedError}
					onValidSubmit={handleSubmit}
				/>
				<div class="text-right">
					<!-- The dynamic suffix contains only an encoded, sanitized `next` path. -->
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						class="text-sm text-muted-foreground underline"
						href={`${resolve('/forgot-password')}${nextQuery}`}
					>
						Forgot password?
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</div>
				{#if authConfig.allowMagicLink}
					<div class="flex items-center gap-3" aria-hidden="true">
						<Separator class="flex-1" />
						<span class="text-xs text-muted-foreground uppercase">or</span>
						<Separator class="flex-1" />
					</div>
					<Button
						type="button"
						variant="outline"
						class="w-full"
						onclick={() => {
							formError = null;
							preferMagicLink = true;
						}}
						data-testid="auth-switch-magic-link"
					>
						Sign in with magic link
					</Button>
				{/if}
			{/if}
			<AuthProviderOptions {next} />
		</Card.Content>
		{#if authConfig.allowSignups && authConfig.allowPassword}
			<Card.Footer class="justify-center">
				<p class="text-sm text-muted-foreground">
					New here?
					<!-- The dynamic suffix contains only an encoded, sanitized `next` path. -->
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						class="text-foreground underline"
						href={`${resolve('/signup')}${nextQuery}`}
						data-testid="auth-goto-signup">Create an account</a
					>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</p>
			</Card.Footer>
		{/if}
	</Card.Root>
</div>
