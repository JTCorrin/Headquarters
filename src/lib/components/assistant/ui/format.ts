const CHART_COLORS = [
	'var(--chart-1)',
	'var(--chart-2)',
	'var(--chart-3)',
	'var(--chart-4)',
	'var(--chart-5)'
] as const;

export function chartColor(token: string | undefined, index: number): string {
	switch (token) {
		case 'chart-1':
			return 'var(--chart-1)';
		case 'chart-2':
			return 'var(--chart-2)';
		case 'chart-3':
			return 'var(--chart-3)';
		case 'chart-4':
			return 'var(--chart-4)';
		case 'chart-5':
			return 'var(--chart-5)';
		default:
			return CHART_COLORS[index % CHART_COLORS.length];
	}
}

export function formatNumber(value: unknown, prefix = '', suffix = ''): string {
	const num = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(num)) return String(value ?? '—');
	const formatted = new Intl.NumberFormat(undefined, {
		maximumFractionDigits: Math.abs(num) >= 100 ? 0 : 2
	}).format(num);
	return `${prefix}${formatted}${suffix}`;
}

export function formatCurrencyValue(value: unknown, currency = 'GBP'): string {
	if (typeof value === 'string' && /^[£$€]/.test(value.trim())) return value;
	const num = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(num)) return String(value ?? '—');
	try {
		return new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency: currency.toUpperCase(),
			maximumFractionDigits: 2
		}).format(num);
	} catch {
		return `${currency} ${num.toFixed(2)}`;
	}
}

export function formatDateValue(value: unknown): string {
	if (typeof value !== 'string' || !value.trim()) return '—';
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return value;
	return new Intl.DateTimeFormat(undefined, {
		year: 'numeric',
		month: 'short',
		day: 'numeric'
	}).format(parsed);
}

export function isSafeAppHref(href: string | undefined): href is string {
	if (!href) return false;
	const trimmed = href.trim();
	return trimmed.startsWith('/') && !trimmed.startsWith('//');
}

export function isSafeExternalHref(href: string | undefined): href is string {
	if (!href) return false;
	try {
		const url = new URL(href);
		return url.protocol === 'https:' || url.protocol === 'http:';
	} catch {
		return false;
	}
}
