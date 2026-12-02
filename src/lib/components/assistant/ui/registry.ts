import { defineRegistry } from '@json-render/svelte';
import { assistantCatalog } from '$lib/assistant/catalog.js';
import JrActionBar from './jr-action-bar.svelte';
import JrAlertBanner from './jr-alert-banner.svelte';
import JrBarChart from './jr-bar-chart.svelte';
import JrCard from './jr-card.svelte';
import JrDataTable from './jr-data-table.svelte';
import JrDonutChart from './jr-donut-chart.svelte';
import JrEntityCard from './jr-entity-card.svelte';
import JrGrid from './jr-grid.svelte';
import JrLineChart from './jr-line-chart.svelte';
import JrMetricCard from './jr-metric-card.svelte';
import JrStack from './jr-stack.svelte';
import JrTaskChecklist from './jr-task-checklist.svelte';
import JrTimelineFeed from './jr-timeline-feed.svelte';

export const { registry: assistantUiRegistry } = defineRegistry(assistantCatalog, {
	components: {
		Stack: JrStack,
		Grid: JrGrid,
		Card: JrCard,
		MetricCard: JrMetricCard,
		AlertBanner: JrAlertBanner,
		EntityCard: JrEntityCard,
		DataTable: JrDataTable,
		TaskChecklist: JrTaskChecklist,
		TimelineFeed: JrTimelineFeed,
		BarChart: JrBarChart,
		LineChart: JrLineChart,
		DonutChart: JrDonutChart,
		ActionBar: JrActionBar
	}
});
