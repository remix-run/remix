<script>
  import { ACTIVITIES, CHART_DATA, METRIC_CARDS, buildData, sortRows } from '../shared.ts'
  import ActivityItem from './ActivityItem.svelte'
  import ChartBar from './ChartBar.svelte'
  import DashboardTableRow from './DashboardTableRow.svelte'
  import FormWidgets from './FormWidgets.svelte'
  import MetricCard from './MetricCard.svelte'
  import SearchInput from './SearchInput.svelte'

  let { onSwitchToTable, initialRows } = $props()
  let dashboardRows = $state(initialRows ?? buildData(300))

  function sortDashboardAsc() {
    dashboardRows = sortRows(dashboardRows, true)
  }

  function sortDashboardDesc() {
    dashboardRows = sortRows(dashboardRows, false)
  }
</script>

<div class="container" style="max-width: 1400px">
  <div style="display: flex; margin-bottom: 20px; align-items: center; justify-content: space-between">
    <h1 style="margin: 0">Dashboard</h1>
    <button
      id="switchToTable"
      class="btn btn-primary"
      type="button"
      onclick={onSwitchToTable}
      onfocus={(e) => {
        e.currentTarget.style.outline = '2px solid #222'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onblur={(e) => {
        e.currentTarget.style.outline = ''
      }}
    >
      Switch to Table
    </button>
  </div>

  <div style="display: flex; gap: 20px; margin-bottom: 20px">
    <div style="flex: 1; display: flex; gap: 16px">
      {#each METRIC_CARDS as card (card.id)}
        <MetricCard {...card} />
      {/each}
    </div>
  </div>

  <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px">
    <div style="padding: 20px; background-color: #fff; border: 1px solid #ddd; border-radius: 8px">
      <h3 style="margin-top: 0; margin-bottom: 16px">Sales Performance</h3>
      <div style="display: flex; align-items: flex-end; justify-content: space-around; height: 200px; padding: 20px 0">
        {#each CHART_DATA as value, index (index)}
          <ChartBar {value} {index} />
        {/each}
      </div>
    </div>

    <div style="padding: 20px; background-color: #fff; border: 1px solid #ddd; border-radius: 8px">
      <h3 style="margin-top: 0; margin-bottom: 16px">Recent Activity</h3>
      <ul style="list-style: none; padding: 0; margin: 0; max-height: 200px; overflow-y: auto">
        {#each ACTIVITIES as activity (activity.id)}
          <ActivityItem {...activity} />
        {/each}
      </ul>
    </div>
  </div>

  <div style="margin-bottom: 20px">
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px">
      <div style="display: flex; align-items: center; gap: 12px">
        <h3 style="margin: 0">Dashboard Items</h3>
        <button
          id="sortDashboardAsc"
          class="btn btn-primary"
          type="button"
          onclick={sortDashboardAsc}
          style="padding: 4px 8px; font-size: 12px"
        >
          Sort ↑
        </button>
        <button
          id="sortDashboardDesc"
          class="btn btn-primary"
          type="button"
          onclick={sortDashboardDesc}
          style="padding: 4px 8px; font-size: 12px"
        >
          Sort ↓
        </button>
      </div>
      <SearchInput />
    </div>
    <div style="background-color: #fff; border: 1px solid #ddd; border-radius: 8px; overflow: hidden">
      <table style="width: 100%; border-collapse: collapse">
        <thead>
          <tr style="background-color: #f5f5f5">
            <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">ID</th>
            <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Label</th>
            <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Status</th>
            <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Value</th>
            <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Actions</th>
          </tr>
        </thead>
        <tbody>
          {#each dashboardRows as row (row.id)}
            <DashboardTableRow {row} />
          {/each}
        </tbody>
      </table>
    </div>
  </div>

  <FormWidgets />
</div>
