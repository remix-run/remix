<script setup>
import { ref } from 'vue'
import { get1000Rows, get10000Rows, remove, sortRows, swapRows } from '../shared.ts'
import Dashboard from './Dashboard.vue'

let props = defineProps({
  initialRows: Array,
})

let rows = ref(props.initialRows ?? [])
let selected = ref(null)
let view = ref('table')

function run() {
  rows.value = get1000Rows()
  selected.value = null
}

function runLots() {
  rows.value = get10000Rows()
  selected.value = null
}

function add() {
  rows.value = [...rows.value, ...get1000Rows()]
}

function update() {
  let current = rows.value
  for (let i = 0; i < current.length; i += 10) {
    current[i].label += ' !!!'
  }
}

function clear() {
  rows.value = []
  selected.value = null
}

function swap() {
  rows.value = swapRows(rows.value)
}

function removeRow(id) {
  rows.value = remove(rows.value, id)
}

function sortAsc() {
  rows.value = sortRows(rows.value, true)
}

function sortDesc() {
  rows.value = sortRows(rows.value, false)
}
</script>

<template>
  <Dashboard v-if="view === 'dashboard'" :on-switch-to-table="() => (view = 'table')" />
  <div v-else class="container">
    <div class="jumbotron">
      <div class="row">
        <div class="col-md-6">
          <h1>Vue</h1>
        </div>
        <div class="col-md-6">
          <div class="row">
            <div class="col-sm-6 smallpad">
              <button id="run" class="btn btn-primary btn-block" type="button" @click="run">
                Create 1,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="runlots" class="btn btn-primary btn-block" type="button" @click="runLots">
                Create 10,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="add" class="btn btn-primary btn-block" type="button" @click="add">
                Append 1,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="update" class="btn btn-primary btn-block" type="button" @click="update">
                Update every 10th row
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="clear" class="btn btn-primary btn-block" type="button" @click="clear">
                Clear
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="swaprows" class="btn btn-primary btn-block" type="button" @click="swap">
                Swap Rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="sortasc" class="btn btn-primary btn-block" type="button" @click="sortAsc">
                Sort Ascending
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button
                id="sortdesc"
                class="btn btn-primary btn-block"
                type="button"
                @click="sortDesc"
              >
                Sort Descending
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button
                id="switchToDashboard"
                class="btn btn-primary btn-block"
                type="button"
                @click="view = 'dashboard'"
              >
                Switch to Dashboard
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <table class="table table-hover table-striped test-data">
      <tbody>
        <tr v-for="row in rows" :key="row.id" :class="selected === row.id ? 'danger' : ''">
          <td class="col-md-1">{{ row.id }}</td>
          <td class="col-md-4">
            <a href="#" @click.prevent="selected = row.id">{{ row.label }}</a>
          </td>
          <td class="col-md-1">
            <a href="#" @click.prevent="removeRow(row.id)">
              <span class="glyphicon glyphicon-remove" aria-hidden="true"></span>
            </a>
          </td>
          <td class="col-md-6"></td>
        </tr>
      </tbody>
    </table>
    <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true"></span>
  </div>
</template>
