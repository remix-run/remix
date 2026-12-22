<script setup>
import { ref } from 'vue'
import { ACTIVITIES, CHART_DATA, METRIC_CARDS, buildData, sortRows } from '../shared.ts'
import ActivityItem from './ActivityItem.vue'
import ChartBar from './ChartBar.vue'
import DashboardTableRow from './DashboardTableRow.vue'
import FormWidgets from './FormWidgets.vue'
import MetricCard from './MetricCard.vue'
import SearchInput from './SearchInput.vue'

let props = defineProps({
  onSwitchToTable: Function,
  initialRows: Array,
})

let dashboardRows = ref(props.initialRows ?? buildData(300))

function sortDashboardAsc() {
  dashboardRows.value = sortRows(dashboardRows.value, true)
}

function sortDashboardDesc() {
  dashboardRows.value = sortRows(dashboardRows.value, false)
}

function onFocus(e) {
  e.currentTarget.style.outline = '2px solid #222'
  e.currentTarget.style.outlineOffset = '2px'
}

function onBlur(e) {
  e.currentTarget.style.outline = ''
}
</script>

<template>
  <div class="container" style="max-width: 1400px">
    <div
      style="
        display: flex;
        margin-bottom: 20px;
        align-items: center;
        justify-content: space-between;
      "
    >
      <h1 style="margin: 0">Dashboard</h1>
      <button
        id="switchToTable"
        class="btn btn-primary"
        type="button"
        @click="onSwitchToTable"
        @focus="onFocus"
        @blur="onBlur"
      >
        Switch to Table
      </button>
    </div>

    <div style="display: flex; gap: 20px; margin-bottom: 20px">
      <div style="flex: 1; display: flex; gap: 16px">
        <MetricCard v-for="card in METRIC_CARDS" :key="card.id" v-bind="card" />
      </div>
    </div>

    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px">
      <div
        style="padding: 20px; background-color: #fff; border: 1px solid #ddd; border-radius: 8px"
      >
        <h3 style="margin-top: 0; margin-bottom: 16px">Sales Performance</h3>
        <div
          style="
            display: flex;
            align-items: flex-end;
            justify-content: space-around;
            height: 200px;
            padding: 20px 0;
          "
        >
          <ChartBar
            v-for="(value, index) in CHART_DATA"
            :key="index"
            :value="value"
            :index="index"
          />
        </div>
      </div>

      <div
        style="padding: 20px; background-color: #fff; border: 1px solid #ddd; border-radius: 8px"
      >
        <h3 style="margin-top: 0; margin-bottom: 16px">Recent Activity</h3>
        <ul style="list-style: none; padding: 0; margin: 0; max-height: 200px; overflow-y: auto">
          <ActivityItem v-for="activity in ACTIVITIES" :key="activity.id" v-bind="activity" />
        </ul>
      </div>
    </div>

    <div style="margin-bottom: 20px">
      <div
        style="
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 12px;
        "
      >
        <div style="display: flex; align-items: center; gap: 12px">
          <h3 style="margin: 0">Dashboard Items</h3>
          <button
            id="sortDashboardAsc"
            class="btn btn-primary"
            type="button"
            style="padding: 4px 8px; font-size: 12px"
            @click="sortDashboardAsc"
          >
            Sort ↑
          </button>
          <button
            id="sortDashboardDesc"
            class="btn btn-primary"
            type="button"
            style="padding: 4px 8px; font-size: 12px"
            @click="sortDashboardDesc"
          >
            Sort ↓
          </button>
        </div>
        <SearchInput />
      </div>
      <div
        style="background-color: #fff; border: 1px solid #ddd; border-radius: 8px; overflow: hidden"
      >
        <table style="width: 100%; border-collapse: collapse">
          <thead>
            <tr style="background-color: #f5f5f5">
              <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">ID</th>
              <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Label</th>
              <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Status</th>
              <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">Value</th>
              <th style="padding: 12px; text-align: left; border-bottom: 2px solid #ddd">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            <DashboardTableRow v-for="row in dashboardRows" :key="row.id" :row="row" />
          </tbody>
        </table>
      </div>
    </div>

    <FormWidgets />
  </div>
</template>
