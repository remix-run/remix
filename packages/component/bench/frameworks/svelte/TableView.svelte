<script>
  import {
    get1000Rows,
    get10000Rows,
    remove,
    sortRows,
    swapRows,
  } from '../shared.ts'
  import Dashboard from './Dashboard.svelte'

  let { initialRows } = $props()
  let rows = $state(initialRows ?? [])
  let selected = $state(null)
  let view = $state('table')

  function run() {
    rows = get1000Rows()
    selected = null
  }

  function runLots() {
    rows = get10000Rows()
    selected = null
  }

  function add() {
    rows = [...rows, ...get1000Rows()]
  }

  function update() {
    for (let i = 0; i < rows.length; i += 10) {
      rows[i].label += ' !!!'
    }
  }

  function clear() {
    rows = []
    selected = null
  }

  function swap() {
    rows = swapRows(rows)
  }

  function removeRow(id) {
    rows = remove(rows, id)
  }

  function sortAsc() {
    rows = sortRows(rows, true)
  }

  function sortDesc() {
    rows = sortRows(rows, false)
  }
</script>

{#if view === 'dashboard'}
  <Dashboard onSwitchToTable={() => (view = 'table')} />
{:else}
  <div class="container">
    <div class="jumbotron">
      <div class="row">
        <div class="col-md-6">
          <h1>Svelte</h1>
        </div>
        <div class="col-md-6">
          <div class="row">
            <div class="col-sm-6 smallpad">
              <button id="run" class="btn btn-primary btn-block" type="button" onclick={run}>
                Create 1,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="runlots" class="btn btn-primary btn-block" type="button" onclick={runLots}>
                Create 10,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="add" class="btn btn-primary btn-block" type="button" onclick={add}>
                Append 1,000 rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="update" class="btn btn-primary btn-block" type="button" onclick={update}>
                Update every 10th row
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="clear" class="btn btn-primary btn-block" type="button" onclick={clear}>
                Clear
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="swaprows" class="btn btn-primary btn-block" type="button" onclick={swap}>
                Swap Rows
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="sortasc" class="btn btn-primary btn-block" type="button" onclick={sortAsc}>
                Sort Ascending
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button id="sortdesc" class="btn btn-primary btn-block" type="button" onclick={sortDesc}>
                Sort Descending
              </button>
            </div>
            <div class="col-sm-6 smallpad">
              <button
                id="switchToDashboard"
                class="btn btn-primary btn-block"
                type="button"
                onclick={() => (view = 'dashboard')}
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
        {#each rows as row (row.id)}
          <tr class={selected === row.id ? 'danger' : ''}>
            <td class="col-md-1">{row.id}</td>
            <td class="col-md-4">
              <a
                href="#"
                onclick={(event) => {
                  event.preventDefault()
                  selected = row.id
                }}
              >
                {row.label}
              </a>
            </td>
            <td class="col-md-1">
              <a
                href="#"
                onclick={(event) => {
                  event.preventDefault()
                  removeRow(row.id)
                }}
              >
                <span class="glyphicon glyphicon-remove" aria-hidden="true"></span>
              </a>
            </td>
            <td class="col-md-6"></td>
          </tr>
        {/each}
      </tbody>
    </table>
    <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true"></span>
  </div>
{/if}
