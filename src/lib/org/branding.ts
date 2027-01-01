export {
	formatOrgCountryName,
	formatOrgLetterheadLines
} from '../../../supabase/functions/_shared/letterhead.ts';

export async function loadOrgLogoDataUrl(
	logoUrl: string | null | undefined
): Promise<string | undefined> {
	if (!logoUrl) return undefined;
	try {
		const response = await fetch(logoUrl);
		if (!response.ok) return undefined;
		const blob = await response.blob();
		return await new Promise<string | undefined>((resolve) => {
			const reader = new FileReader();
			reader.onload = () => {
				resolve(typeof reader.result === 'string' ? reader.result : undefined);
			};
			reader.onerror = () => resolve(undefined);
			reader.readAsDataURL(blob);
		});
	} catch {
		return undefined;
	}
}
