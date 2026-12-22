import { signal, batch, useComputed, useSignal, type Signal } from '@preact/signals'
import {
  ACTIVITIES,
  CHART_DATA,
  CHECKBOX_LABELS,
  DROPDOWN_ACTIONS,
  METRIC_CARDS,
  RADIO_LABELS,
  buildData as buildPlainData,
  sortRows as sortPlainRows,
} from '../shared.ts'
import type { Row as PlainRow } from '../shared.ts'

export type SignalRow = { id: number; label: Signal<string> }

export function buildSignalData(count: number): SignalRow[] {
  let plainData = buildPlainData(count)
  return plainData.map((row) => ({
    id: row.id,
    label: signal(row.label),
  }))
}

// Top-level signals for CSR table view
let data = signal<SignalRow[]>([])
let selected = signal<number | null>(null)
let view = signal<'table' | 'dashboard'>('table')

let run = () => {
  data.value = buildSignalData(1000)
  selected.value = null
}

let runLots = () => {
  data.value = buildSignalData(10000)
  selected.value = null
}

let add = () => {
  data.value = data.value.concat(buildSignalData(1000))
}

let update = () => {
  batch(() => {
    for (let i = 0, d = data.value, len = d.length; i < len; i += 10) {
      d[i].label.value = d[i].label.value + ' !!!'
    }
  })
}

let clear = () => {
  data.value = []
  selected.value = null
}

let swap = () => {
  let d = data.value.slice()
  if (d.length > 998) {
    let tmp = d[1]
    d[1] = d[998]
    d[998] = tmp
    data.value = d
  }
}

let removeRow = (id: number) => {
  let idx = data.value.findIndex((d) => d.id === id)
  data.value = [...data.value.slice(0, idx), ...data.value.slice(idx + 1)]
}

let selectRow = (id: number) => {
  selected.value = id
}

let sortByDirection = (ascending: boolean) => {
  let current = data.value
  let byId = new Map<number, SignalRow>()
  let plainRows: PlainRow[] = new Array(current.length)
  for (let i = 0; i < current.length; i++) {
    let row = current[i]
    byId.set(row.id, row)
    plainRows[i] = { id: row.id, label: row.label.value }
  }
  let sorted = sortPlainRows(plainRows, ascending)
  data.value = sorted.map((plainRow) => byId.get(plainRow.id)!)
}

let sortAsc = () => sortByDirection(true)
let sortDesc = () => sortByDirection(false)

let switchToDashboard = () => {
  view.value = 'dashboard'
}

let switchToTable = () => {
  view.value = 'table'
}

export function MetricCard({
  label,
  value,
  change,
}: {
  id: number
  label: string
  value: string
  change: string
}) {
  let cardSelected = useSignal(false)
  let hovered = useSignal(false)

  return (
    <div
      class={`metric-card ${cardSelected.value ? 'selected' : ''}`}
      onClick={() => (cardSelected.value = !cardSelected.value)}
      onMouseEnter={() => (hovered.value = true)}
      onMouseLeave={() => (hovered.value = false)}
      onFocus={(e: any) => {
        e.currentTarget.style.outline = '2px solid #222'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onBlur={(e: any) => {
        e.currentTarget.style.outline = ''
      }}
      tabIndex={0}
      style={{
        backgroundColor: hovered.value ? '#f5f5f5' : '#fff',
        transform: hovered.value && !cardSelected.value ? 'translateY(-2px)' : 'translateY(0)',
        transition: 'all 0.2s',
        padding: '20px',
        border: '1px solid #ddd',
        borderRadius: '8px',
        cursor: 'pointer',
        boxShadow: cardSelected.value ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)',
      }}
    >
      <div style={{ fontSize: '14px', color: '#666', marginBottom: '8px' }}>{label}</div>
      <div style={{ fontSize: '24px', fontWeight: 'bold', marginBottom: '4px' }}>{value}</div>
      <div style={{ fontSize: '12px', color: change.startsWith('+') ? '#28a745' : '#dc3545' }}>
        {change}
      </div>
    </div>
  )
}

export function ChartBar({ value }: { value: number; index: number }) {
  let hovered = useSignal(false)

  return (
    <div
      class="chart-bar"
      style={{
        height: `${value}%`,
        backgroundColor: hovered.value ? '#286090' : '#337ab7',
        width: '30px',
        margin: '0 2px',
        cursor: 'pointer',
        transition: 'all 0.2s',
        opacity: hovered.value ? 0.9 : 1,
        transform: hovered.value ? 'scaleY(1.1)' : 'scaleY(1)',
      }}
      onClick={() => {}}
      onMouseEnter={() => (hovered.value = true)}
      onMouseLeave={() => (hovered.value = false)}
      onFocus={(e: any) => {
        e.currentTarget.style.outline = '2px solid #222'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onBlur={(e: any) => {
        e.currentTarget.style.outline = ''
      }}
      tabIndex={0}
    />
  )
}

export function ActivityItem({
  title,
  time,
  icon,
}: {
  id: number
  title: string
  time: string
  icon: string
}) {
  let read = useSignal(false)
  let hovered = useSignal(false)

  return (
    <li
      class={`activity-item ${read.value ? 'read' : ''}`}
      onClick={() => (read.value = !read.value)}
      onMouseEnter={() => (hovered.value = true)}
      onMouseLeave={() => (hovered.value = false)}
      style={{
        padding: '12px',
        borderBottom: '1px solid #eee',
        cursor: 'pointer',
        backgroundColor: hovered.value
          ? '#f5f5f5'
          : read.value
            ? 'rgba(245, 245, 245, 0.6)'
            : '#fff',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
      }}
    >
      <span
        style={{
          width: '32px',
          height: '32px',
          borderRadius: '50%',
          backgroundColor: '#337ab7',
          color: '#fff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontWeight: 'bold',
        }}
      >
        {icon}
      </span>
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: read.value ? 'normal' : 'bold' }}>{title}</div>
        <div style={{ fontSize: '12px', color: '#666' }}>{time}</div>
      </div>
    </li>
  )
}

export function DropdownMenu({ rowId: _rowId }: { rowId: number }) {
  let open = useSignal(false)
  let hovered = useSignal(false)

  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <button
        class="btn btn-primary"
        onClick={(e: any) => {
          e.stopPropagation()
          open.value = !open.value
        }}
        onMouseEnter={() => (hovered.value = true)}
        onMouseLeave={() => (hovered.value = false)}
        onFocus={(e: any) => {
          e.currentTarget.style.outline = '2px solid #222'
          e.currentTarget.style.outlineOffset = '2px'
        }}
        onBlur={(e: any) => {
          e.currentTarget.style.outline = ''
        }}
        style={{
          padding: '4px 8px',
          fontSize: '12px',
          backgroundColor: hovered.value ? '#286090' : '#337ab7',
        }}
      >
        ⋮
      </button>
      {open.value && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            right: 0,
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '4px',
            boxShadow: '0 4px 8px rgba(0,0,0,0.1)',
            zIndex: 1000,
            minWidth: '150px',
            marginTop: '4px',
          }}
          onMouseLeave={() => (open.value = false)}
        >
          {DROPDOWN_ACTIONS.map((action, idx) => (
            <div
              key={idx}
              onClick={(e: any) => {
                e.stopPropagation()
                open.value = false
              }}
              onMouseEnter={(e: any) => {
                e.currentTarget.style.backgroundColor = '#f5f5f5'
              }}
              onMouseLeave={(e: any) => {
                e.currentTarget.style.backgroundColor = '#fff'
              }}
              style={{
                padding: '8px 12px',
                cursor: 'pointer',
                borderBottom: idx < DROPDOWN_ACTIONS.length - 1 ? '1px solid #eee' : 'none',
              }}
            >
              {action}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function DashboardTableRow({ row }: { row: PlainRow }) {
  let hovered = useSignal(false)
  let rowSelected = useSignal(false)

  return (
    <tr
      class={rowSelected.value ? 'danger' : ''}
      onClick={() => (rowSelected.value = !rowSelected.value)}
      onMouseEnter={() => (hovered.value = true)}
      onMouseLeave={() => (hovered.value = false)}
      style={{
        backgroundColor: hovered.value ? '#f5f5f5' : '#fff',
        cursor: 'pointer',
      }}
    >
      <td style={{ padding: '12px', borderTop: '1px solid #ddd' }}>{row.id}</td>
      <td style={{ padding: '12px', borderTop: '1px solid #ddd' }}>{row.label}</td>
      <td style={{ padding: '12px', borderTop: '1px solid #ddd' }}>
        <span style={{ color: '#28a745' }}>Active</span>
      </td>
      <td style={{ padding: '12px', borderTop: '1px solid #ddd' }}>
        ${(row.id * 10.5).toFixed(2)}
      </td>
      <td style={{ padding: '12px', borderTop: '1px solid #ddd' }}>
        <DropdownMenu rowId={row.id} />
      </td>
    </tr>
  )
}

export function SearchInput() {
  let value = useSignal('')
  let focused = useSignal(false)

  return (
    <input
      type="text"
      placeholder="Search..."
      value={value.value}
      onInput={(e: any) => (value.value = e.target.value)}
      onFocus={() => (focused.value = true)}
      onBlur={() => (focused.value = false)}
      style={{
        padding: '8px 12px',
        border: `1px solid ${focused.value ? '#337ab7' : '#ddd'}`,
        borderRadius: '4px',
        fontSize: '14px',
        width: '300px',
        outline: focused.value ? '2px solid #337ab7' : 'none',
        outlineOffset: '2px',
      }}
    />
  )
}

export function FormWidgets() {
  let selectValue = useSignal('option1')
  let checkboxValues = useSignal<Set<string>>(new Set())
  let radioValue = useSignal('radio1')
  let toggleValue = useSignal(false)
  let progressValue = useSignal(45)

  return (
    <div style={{ padding: '20px', backgroundColor: '#f9f9f9', borderRadius: '8px' }}>
      <h3 style={{ marginTop: 0, marginBottom: '16px' }}>Settings</h3>
      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', marginBottom: '4px', fontSize: '14px' }}>
          Select Option
        </label>
        <select
          value={selectValue.value}
          onChange={(e: any) => (selectValue.value = e.target.value)}
          onFocus={(e: any) => {
            e.currentTarget.style.borderColor = '#337ab7'
            e.currentTarget.style.outline = '2px solid #337ab7'
            e.currentTarget.style.outlineOffset = '2px'
          }}
          onBlur={(e: any) => {
            e.currentTarget.style.borderColor = '#ddd'
            e.currentTarget.style.outline = 'none'
          }}
          style={{
            padding: '6px 12px',
            border: '1px solid #ddd',
            borderRadius: '4px',
            fontSize: '14px',
            width: '100%',
          }}
        >
          <option value="option1">Option 1</option>
          <option value="option2">Option 2</option>
          <option value="option3">Option 3</option>
          <option value="option4">Option 4</option>
        </select>
      </div>
      {CHECKBOX_LABELS.map((label, idx) => (
        <div
          key={idx}
          style={{ marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}
        >
          <input
            type="checkbox"
            id={`checkbox-${idx}`}
            checked={checkboxValues.value.has(`checkbox-${idx}`)}
            onChange={(e: any) => {
              let next = new Set(checkboxValues.value)
              if (e.target.checked) {
                next.add(`checkbox-${idx}`)
              } else {
                next.delete(`checkbox-${idx}`)
              }
              checkboxValues.value = next
            }}
            onFocus={(e: any) => {
              e.currentTarget.style.outline = '2px solid #337ab7'
              e.currentTarget.style.outlineOffset = '2px'
            }}
            onBlur={(e: any) => {
              e.currentTarget.style.outline = ''
            }}
          />
          <label for={`checkbox-${idx}`} style={{ fontSize: '14px', cursor: 'pointer' }}>
            {label}
          </label>
        </div>
      ))}
      <div style={{ marginBottom: '16px' }}>
        {RADIO_LABELS.map((label, idx) => (
          <label key={idx} style={{ display: 'block', marginBottom: '8px', cursor: 'pointer' }}>
            <input
              type="radio"
              name="radio-group"
              value={`radio${idx + 1}`}
              checked={radioValue.value === `radio${idx + 1}`}
              onChange={(e: any) => (radioValue.value = e.target.value)}
              onFocus={(e: any) => {
                e.currentTarget.style.outline = '2px solid #337ab7'
                e.currentTarget.style.outlineOffset = '2px'
              }}
              onBlur={(e: any) => {
                e.currentTarget.style.outline = ''
              }}
              style={{ marginRight: '8px' }}
            />
            {label}
          </label>
        ))}
      </div>
      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', marginBottom: '4px', fontSize: '14px' }}>
          Toggle Switch
        </label>
        <label
          style={{
            display: 'inline-block',
            position: 'relative',
            width: '50px',
            height: '24px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={toggleValue.value}
            onChange={(e: any) => (toggleValue.value = e.target.checked)}
            onFocus={(e: any) => {
              e.currentTarget.style.outline = '2px solid #222'
              e.currentTarget.style.outlineOffset = '2px'
            }}
            onBlur={(e: any) => {
              e.currentTarget.style.outline = ''
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: toggleValue.value ? '#337ab7' : '#ccc',
              borderRadius: '24px',
              transition: 'background-color 0.3s',
            }}
          >
            <span
              style={{
                position: 'absolute',
                content: '""',
                height: '18px',
                width: '18px',
                left: '3px',
                bottom: '3px',
                backgroundColor: '#fff',
                borderRadius: '50%',
                transition: 'transform 0.3s',
                transform: toggleValue.value ? 'translateX(26px)' : 'translateX(0)',
              }}
            />
          </span>
        </label>
      </div>
      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontSize: '14px' }}>
          Progress Bar
        </label>
        <div
          style={{
            width: '100%',
            height: '24px',
            backgroundColor: '#eee',
            borderRadius: '4px',
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          <div
            style={{
              width: `${progressValue.value}%`,
              height: '100%',
              backgroundColor: '#337ab7',
              transition: 'width 0.3s',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontSize: '12px',
            }}
          >
            {progressValue.value}%
          </div>
        </div>
      </div>
    </div>
  )
}

function RowComponent({ id, label }: { id: number; label: Signal<string> }) {
  let rowClass = useComputed(() => (selected.value === id ? 'danger' : ''))
  return (
    <tr class={rowClass}>
      <td class="col-md-1">{id}</td>
      <td class="col-md-4">
        <a
          href="#"
          onClick={(event) => {
            event.preventDefault()
            selectRow(id)
          }}
        >
          {label}
        </a>
      </td>
      <td class="col-md-1">
        <a
          href="#"
          onClick={(event) => {
            event.preventDefault()
            removeRow(id)
          }}
        >
          <span class="glyphicon glyphicon-remove" aria-hidden="true" />
        </a>
      </td>
      <td class="col-md-6" />
    </tr>
  )
}

export function Dashboard({
  onSwitchToTable,
  initialRows,
}: {
  onSwitchToTable: () => void
  initialRows?: PlainRow[]
}) {
  let dashboardRows = useSignal<PlainRow[]>(initialRows ?? buildPlainData(300))

  let sortDashboardAsc = () => {
    dashboardRows.value = sortPlainRows(dashboardRows.value, true)
  }

  let sortDashboardDesc = () => {
    dashboardRows.value = sortPlainRows(dashboardRows.value, false)
  }

  return (
    <div class="container" style={{ maxWidth: '1400px' }}>
      <div
        style={{
          display: 'flex',
          marginBottom: '20px',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <h1 style={{ margin: 0 }}>Dashboard</h1>
        <button
          id="switchToTable"
          class="btn btn-primary"
          type="button"
          onClick={onSwitchToTable}
          onFocus={(e: any) => {
            e.currentTarget.style.outline = '2px solid #222'
            e.currentTarget.style.outlineOffset = '2px'
          }}
          onBlur={(e: any) => {
            e.currentTarget.style.outline = ''
          }}
        >
          Switch to Table
        </button>
      </div>

      <div style={{ display: 'flex', gap: '20px', marginBottom: '20px' }}>
        <div style={{ flex: 1, display: 'flex', gap: '16px' }}>
          {METRIC_CARDS.map((card) => (
            <MetricCard key={card.id} {...card} />
          ))}
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '20px',
          marginBottom: '20px',
        }}
      >
        <div
          style={{
            padding: '20px',
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
          }}
        >
          <h3 style={{ marginTop: 0, marginBottom: '16px' }}>Sales Performance</h3>
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-around',
              height: '200px',
              padding: '20px 0',
            }}
          >
            {CHART_DATA.map((value, index) => (
              <ChartBar key={index} value={value} index={index} />
            ))}
          </div>
        </div>

        <div
          style={{
            padding: '20px',
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
          }}
        >
          <h3 style={{ marginTop: 0, marginBottom: '16px' }}>Recent Activity</h3>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              maxHeight: '200px',
              overflowY: 'auto',
            }}
          >
            {ACTIVITIES.map((activity) => (
              <ActivityItem key={activity.id} {...activity} />
            ))}
          </ul>
        </div>
      </div>

      <div style={{ marginBottom: '20px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <h3 style={{ margin: 0 }}>Dashboard Items</h3>
            <button
              id="sortDashboardAsc"
              class="btn btn-primary"
              type="button"
              onClick={sortDashboardAsc}
              style={{ padding: '4px 8px', fontSize: '12px' }}
            >
              Sort ↑
            </button>
            <button
              id="sortDashboardDesc"
              class="btn btn-primary"
              type="button"
              onClick={sortDashboardDesc}
              style={{ padding: '4px 8px', fontSize: '12px' }}
            >
              Sort ↓
            </button>
          </div>
          <SearchInput />
        </div>
        <div
          style={{
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
            overflow: 'hidden',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ backgroundColor: '#f5f5f5' }}>
                <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}>
                  ID
                </th>
                <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}>
                  Label
                </th>
                <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}>
                  Status
                </th>
                <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}>
                  Value
                </th>
                <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {dashboardRows.value.map((row) => (
                <DashboardTableRow key={row.id} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <FormWidgets />
    </div>
  )
}

export function TableView({ initialRows }: { initialRows?: PlainRow[] }) {
  if (initialRows) {
    data.value = initialRows.map((row) => ({ id: row.id, label: signal(row.label) }))
  }

  let currentView = view.value

  if (currentView === 'dashboard') {
    return <Dashboard onSwitchToTable={switchToTable} />
  }

  return (
    <div class="container">
      <div class="jumbotron">
        <div class="row">
          <div class="col-md-6">
            <h1>Preact Signals</h1>
          </div>
          <div class="col-md-6">
            <div class="row">
              <div class="col-sm-6 smallpad">
                <button id="run" class="btn btn-primary btn-block" type="button" onClick={run}>
                  Create 1,000 rows
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="runlots"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={runLots}
                >
                  Create 10,000 rows
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button id="add" class="btn btn-primary btn-block" type="button" onClick={add}>
                  Append 1,000 rows
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="update"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={update}
                >
                  Update every 10th row
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button id="clear" class="btn btn-primary btn-block" type="button" onClick={clear}>
                  Clear
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="swaprows"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={swap}
                >
                  Swap Rows
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="sortasc"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={sortAsc}
                >
                  Sort Ascending
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="sortdesc"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={sortDesc}
                >
                  Sort Descending
                </button>
              </div>
              <div class="col-sm-6 smallpad">
                <button
                  id="switchToDashboard"
                  class="btn btn-primary btn-block"
                  type="button"
                  onClick={switchToDashboard}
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
          {data.value.map((row) => (
            <RowComponent key={row.id} id={row.id} label={row.label} />
          ))}
        </tbody>
      </table>
      <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true" />
    </div>
  )
}
