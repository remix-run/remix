import { createContext, useContext, useRef, useState } from 'react'
import {
  get100Rows,
  get1000Rows,
  get10000Rows,
  filterHalf,
  buildHydrationHTML,
  remove,
  sortRows,
  swapRows,
  updatedEvery10thRow,
  buildData,
} from '../shared.ts'
import type { Benchmark, Row } from '../shared.ts'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'

export const name = 'react'

// Stateful Metric Card Component
function MetricCard({
  id,
  label,
  value,
  change,
}: {
  id: number
  label: string
  value: string
  change: string
}) {
  let [selected, setSelected] = useState(false)
  let [hovered, setHovered] = useState(false)

  return (
    <div
      className={`metric-card ${selected ? 'selected' : ''}`}
      onClick={() => setSelected(!selected)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        e.currentTarget.style.outline = '2px solid #222'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onBlur={(e) => {
        e.currentTarget.style.outline = ''
      }}
      tabIndex={0}
      style={{
        backgroundColor: hovered ? '#f5f5f5' : '#fff',
        transform: hovered && !selected ? 'translateY(-2px)' : 'translateY(0)',
        transition: 'all 0.2s',
        padding: '20px',
        border: '1px solid #ddd',
        borderRadius: '8px',
        cursor: 'pointer',
        boxShadow: selected ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)',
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

// Stateful Chart Bar Component
function ChartBar({ value, index }: { value: number; index: number }) {
  let [hovered, setHovered] = useState(false)

  return (
    <div
      className="chart-bar"
      style={{
        height: `${value}%`,
        backgroundColor: hovered ? '#286090' : '#337ab7',
        width: '30px',
        margin: '0 2px',
        cursor: 'pointer',
        transition: 'all 0.2s',
        opacity: hovered ? 0.9 : 1,
        transform: hovered ? 'scaleY(1.1)' : 'scaleY(1)',
      }}
      onClick={() => {}}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        e.currentTarget.style.outline = '2px solid #222'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onBlur={(e) => {
        e.currentTarget.style.outline = ''
      }}
      tabIndex={0}
    />
  )
}

// Stateful Activity Item Component
function ActivityItem({
  id,
  title,
  time,
  icon,
}: {
  id: number
  title: string
  time: string
  icon: string
}) {
  let [read, setRead] = useState(false)
  let [hovered, setHovered] = useState(false)

  return (
    <li
      className={`activity-item ${read ? 'read' : ''}`}
      onClick={() => setRead(!read)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        padding: '12px',
        borderBottom: '1px solid #eee',
        cursor: 'pointer',
        backgroundColor: hovered ? '#f5f5f5' : read ? 'rgba(245, 245, 245, 0.6)' : '#fff',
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
        <div style={{ fontWeight: read ? 'normal' : 'bold' }}>{title}</div>
        <div style={{ fontSize: '12px', color: '#666' }}>{time}</div>
      </div>
    </li>
  )
}

// Stateful Dropdown Menu Component
function DropdownMenu({ rowId }: { rowId: number }) {
  let [open, setOpen] = useState(false)
  let [hovered, setHovered] = useState(false)

  let actions = ['View Details', 'Edit', 'Duplicate', 'Archive', 'Delete']

  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <button
        className="btn btn-primary"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(!open)
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={(e) => {
          e.currentTarget.style.outline = '2px solid #222'
          e.currentTarget.style.outlineOffset = '2px'
        }}
        onBlur={(e) => {
          e.currentTarget.style.outline = ''
        }}
        style={{
          padding: '4px 8px',
          fontSize: '12px',
          backgroundColor: hovered ? '#286090' : '#337ab7',
        }}
      >
        ⋮
      </button>
      {open && (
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
          onMouseLeave={() => setOpen(false)}
        >
          {actions.map((action, idx) => (
            <div
              key={idx}
              onClick={(e) => {
                e.stopPropagation()
                setOpen(false)
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = '#f5f5f5'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = '#fff'
              }}
              style={{
                padding: '8px 12px',
                cursor: 'pointer',
                borderBottom: idx < actions.length - 1 ? '1px solid #eee' : 'none',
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

// Stateful Dashboard Table Row Component
function DashboardTableRow({ row }: { row: Row }) {
  let [hovered, setHovered] = useState(false)
  let [selected, setSelected] = useState(false)

  return (
    <tr
      className={selected ? 'danger' : ''}
      onClick={() => setSelected(!selected)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        backgroundColor: hovered ? '#f5f5f5' : '#fff',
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

// Stateful Search Input Component
function SearchInput() {
  let [value, setValue] = useState('')
  let [focused, setFocused] = useState(false)

  return (
    <input
      type="text"
      placeholder="Search..."
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        padding: '8px 12px',
        border: `1px solid ${focused ? '#337ab7' : '#ddd'}`,
        borderRadius: '4px',
        fontSize: '14px',
        width: '300px',
        outline: focused ? '2px solid #337ab7' : 'none',
        outlineOffset: '2px',
      }}
    />
  )
}

// Stateful Form Widgets Component
function FormWidgets() {
  let [selectValue, setSelectValue] = useState('option1')
  let [checkboxValues, setCheckboxValues] = useState<Set<string>>(new Set())
  let [radioValue, setRadioValue] = useState('radio1')
  let [toggleValue, setToggleValue] = useState(false)
  let [progressValue, setProgressValue] = useState(45)

  return (
    <div style={{ padding: '20px', backgroundColor: '#f9f9f9', borderRadius: '8px' }}>
      <h3 style={{ marginTop: 0, marginBottom: '16px' }}>Settings</h3>
      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', marginBottom: '4px', fontSize: '14px' }}>
          Select Option
        </label>
        <select
          value={selectValue}
          onChange={(e) => setSelectValue(e.target.value)}
          onFocus={(e) => {
            e.currentTarget.style.borderColor = '#337ab7'
            e.currentTarget.style.outline = '2px solid #337ab7'
            e.currentTarget.style.outlineOffset = '2px'
          }}
          onBlur={(e) => {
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
      {['Checkbox 1', 'Checkbox 2', 'Checkbox 3'].map((label, idx) => (
        <div
          key={idx}
          style={{ marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}
        >
          <input
            type="checkbox"
            id={`checkbox-${idx}`}
            checked={checkboxValues.has(`checkbox-${idx}`)}
            onChange={(e) => {
              let next = new Set(checkboxValues)
              if (e.target.checked) {
                next.add(`checkbox-${idx}`)
              } else {
                next.delete(`checkbox-${idx}`)
              }
              setCheckboxValues(next)
            }}
            onFocus={(e) => {
              e.currentTarget.style.outline = '2px solid #337ab7'
              e.currentTarget.style.outlineOffset = '2px'
            }}
            onBlur={(e) => {
              e.currentTarget.style.outline = ''
            }}
          />
          <label htmlFor={`checkbox-${idx}`} style={{ fontSize: '14px', cursor: 'pointer' }}>
            {label}
          </label>
        </div>
      ))}
      <div style={{ marginBottom: '16px' }}>
        {['Radio 1', 'Radio 2', 'Radio 3'].map((label, idx) => (
          <label key={idx} style={{ display: 'block', marginBottom: '8px', cursor: 'pointer' }}>
            <input
              type="radio"
              name="radio-group"
              value={`radio${idx + 1}`}
              checked={radioValue === `radio${idx + 1}`}
              onChange={(e) => setRadioValue(e.target.value)}
              onFocus={(e) => {
                e.currentTarget.style.outline = '2px solid #337ab7'
                e.currentTarget.style.outlineOffset = '2px'
              }}
              onBlur={(e) => {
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
            checked={toggleValue}
            onChange={(e) => setToggleValue(e.target.checked)}
            onFocus={(e) => {
              e.currentTarget.style.outline = '2px solid #222'
              e.currentTarget.style.outlineOffset = '2px'
            }}
            onBlur={(e) => {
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
              backgroundColor: toggleValue ? '#337ab7' : '#ccc',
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
                transform: toggleValue ? 'translateX(26px)' : 'translateX(0)',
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
              width: `${progressValue}%`,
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
            {progressValue}%
          </div>
        </div>
      </div>
    </div>
  )
}

function Dashboard({ onSwitchToTable }: { onSwitchToTable: () => void }) {
  let [dashboardRows, setDashboardRows] = useState(() => buildData(300))

  let sortDashboardAsc = () => {
    setDashboardRows((current) => sortRows(current, true))
  }

  let sortDashboardDesc = () => {
    setDashboardRows((current) => sortRows(current, false))
  }
  let chartData = [65, 45, 78, 52, 89, 34, 67, 91, 43, 56, 72, 38, 55, 82, 47, 63, 71, 39, 58, 84]
  let activities = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    title: `Activity ${i + 1}: ${['Order placed', 'Payment received', 'Shipment created', 'Customer registered', 'Product updated'][i % 5]}`,
    time: `${i + 1} ${i === 0 ? 'minute' : 'minutes'} ago`,
    icon: ['O', 'P', 'S', 'C', 'U'][i % 5],
  }))

  return (
    <div className="container" style={{ maxWidth: '1400px' }}>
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
          className="btn btn-primary"
          type="button"
          onClick={onSwitchToTable}
          onFocus={(e) => {
            e.currentTarget.style.outline = '2px solid #222'
            e.currentTarget.style.outlineOffset = '2px'
          }}
          onBlur={(e) => {
            e.currentTarget.style.outline = ''
          }}
        >
          Switch to Table
        </button>
      </div>

      <div style={{ display: 'flex', gap: '20px', marginBottom: '20px' }}>
        <div style={{ flex: 1, display: 'flex', gap: '16px' }}>
          <MetricCard id={1} label="Total Sales" value="$125,430" change="+12.5%" />
          <MetricCard id={2} label="Orders" value="1,234" change="+8.2%" />
          <MetricCard id={3} label="Customers" value="5,678" change="+15.3%" />
          <MetricCard id={4} label="Revenue" value="$89,123" change="+9.7%" />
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
            {chartData.map((value, index) => (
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
            {activities.map((activity) => (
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
              className="btn btn-primary"
              type="button"
              onClick={sortDashboardAsc}
              style={{ padding: '4px 8px', fontSize: '12px' }}
            >
              Sort ↑
            </button>
            <button
              id="sortDashboardDesc"
              className="btn btn-primary"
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
              {dashboardRows.map((row) => (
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

function RowItem({
  row,
  selected,
  onSelect,
  onRemove,
}: {
  row: Row
  selected: boolean
  onSelect: (id: number) => void
  onRemove: (id: number) => void
}) {
  let rowId = row.id
  return (
    <tr className={selected ? 'danger' : ''}>
      <td className="col-md-1">{rowId}</td>
      <td className="col-md-4">
        <a onClick={() => onSelect(rowId)}>{row.label}</a>
      </td>
      <td className="col-md-1">
        <a onClick={() => onRemove(rowId)}>
          <span className="glyphicon glyphicon-remove" aria-hidden="true" />
        </a>
      </td>
      <td className="col-md-6" />
    </tr>
  )
}

function ComponentsView({ onSwitchToTable }: { onSwitchToTable: () => void }) {
  let [rows, setRows] = useState<Row[]>([])
  let [selected, setSelected] = useState<number | null>(null)

  let onSelect = (id: number) => setSelected(id)
  let onRemove = (id: number) => setRows((current) => remove(current, id))

  return (
    <div className="container">
      <div className="jumbotron">
        <h1>React Components List</h1>
        <button
          id="createComp1k"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            setRows(get1000Rows())
            setSelected(null)
          }}
        >
          Create 1,000 component rows
        </button>
        <button
          id="updateComp1k"
          className="btn btn-primary"
          type="button"
          onClick={() => setRows((current) => updatedEvery10thRow(current))}
        >
          Update every 10th component row
        </button>
        <button
          id="clearComp1k"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            setRows([])
            setSelected(null)
          }}
        >
          Clear
        </button>
        <button
          id="switchToTable"
          className="btn btn-primary"
          type="button"
          onClick={onSwitchToTable}
        >
          Switch to Table
        </button>
      </div>
      <table className="table table-hover table-striped test-data">
        <tbody>
          {rows.map((row) => (
            <RowItem
              key={row.id}
              row={row}
              selected={selected === row.id}
              onSelect={onSelect}
              onRemove={onRemove}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function MixinsView({ onSwitchToTable }: { onSwitchToTable: () => void }) {
  let [rows, setRows] = useState<Row[]>([])
  let [selected, setSelected] = useState<number | null>(null)
  let lastNodeRef = useRef<Element | null>(null)

  return (
    <div className="container">
      <div className="jumbotron">
        <h1>React Mixins Equivalent List</h1>
        <button
          id="createMix1k"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            setRows(get1000Rows())
            setSelected(null)
          }}
        >
          Create 1,000 styled rows
        </button>
        <button
          id="updateMix1k"
          className="btn btn-primary"
          type="button"
          onClick={() => setRows((current) => updatedEvery10thRow(current))}
        >
          Update every 10th styled row
        </button>
        <button
          id="clearMix1k"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            setRows([])
            setSelected(null)
          }}
        >
          Clear
        </button>
        <button
          id="switchToTable"
          className="btn btn-primary"
          type="button"
          onClick={onSwitchToTable}
        >
          Switch to Table
        </button>
      </div>
      <table className="table table-hover table-striped test-data">
        <tbody>
          {rows.map((row) => {
            let rowId = row.id
            let highlighted = row.label.endsWith(' !!!')
            return (
              <tr
                key={rowId}
                className={selected === rowId ? 'danger' : ''}
                style={{ backgroundColor: highlighted ? '#fff8dc' : '#fff' }}
                ref={(node) => {
                  lastNodeRef.current = node
                }}
              >
                <td style={{ padding: '8px', width: '80px' }}>{rowId}</td>
                <td style={{ padding: '8px' }}>
                  <a
                    style={{ color: highlighted ? '#b35c00' : '#337ab7', cursor: 'pointer' }}
                    onClick={() => setSelected(rowId)}
                  >
                    {row.label}
                  </a>
                </td>
                <td style={{ padding: '8px', width: '40px' }}>
                  <a onClick={() => setRows((current) => remove(current, rowId))}>
                    <span className="glyphicon glyphicon-remove" aria-hidden="true" />
                  </a>
                </td>
                <td className="col-md-6" data-has-ref={lastNodeRef.current ? '1' : '0'} />
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const ThemeContext = createContext<'light' | 'dark'>('light')

function ContextLeaf({ id }: { id: number }) {
  let theme = useContext(ThemeContext)
  let isDark = theme === 'dark'
  return (
    <span
      className={`badge ${isDark ? 'dark' : 'light'}`}
      style={{
        display: 'inline-block',
        padding: '4px 8px',
        margin: '2px',
        backgroundColor: isDark ? '#222' : '#eee',
        color: isDark ? '#fff' : '#222',
      }}
    >
      #{id}:{theme}
    </span>
  )
}

function ContextBranch({ depth, branchId }: { depth: number; branchId: number }) {
  if (depth === 0) {
    return (
      <div>
        <ContextLeaf id={branchId * 4} />
        <ContextLeaf id={branchId * 4 + 1} />
        <ContextLeaf id={branchId * 4 + 2} />
        <ContextLeaf id={branchId * 4 + 3} />
      </div>
    )
  }
  return (
    <div>
      <ContextBranch depth={depth - 1} branchId={branchId} />
    </div>
  )
}

function ContextView({ onSwitchToTable }: { onSwitchToTable: () => void }) {
  let [theme, setTheme] = useState<'light' | 'dark'>('light')
  let branches = Array.from({ length: 50 }, (_, i) => i)

  return (
    <ThemeContext.Provider value={theme}>
      <div className="container">
        <div className="jumbotron">
          <h1>React Context Tree</h1>
          <button
            id="toggleTheme"
            className="btn btn-primary"
            type="button"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          >
            Toggle Theme ({theme})
          </button>
          <button
            id="switchToTable"
            className="btn btn-primary"
            type="button"
            onClick={onSwitchToTable}
          >
            Switch to Table
          </button>
        </div>
        <div>
          {branches.map((branchId) => (
            <ContextBranch key={branchId} depth={3} branchId={branchId} />
          ))}
        </div>
      </div>
    </ThemeContext.Provider>
  )
}

function HydrateTable({ rows }: { rows: Row[] }) {
  let [selected, setSelected] = useState<number | null>(null)
  return (
    <table className="table table-hover table-striped test-data">
      <tbody>
        {rows.map((row) => {
          let rowId = row.id
          return (
            <tr key={rowId} className={selected === rowId ? 'danger' : ''}>
              <td className="col-md-1">{rowId}</td>
              <td className="col-md-4">
                <a onClick={() => setSelected(rowId)}>{row.label}</a>
              </td>
              <td className="col-md-1">
                <a onClick={() => {}}>
                  <span className="glyphicon glyphicon-remove" aria-hidden="true" />
                </a>
              </td>
              <td className="col-md-6" />
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function HydrateView({ onSwitchToTable }: { onSwitchToTable: () => void }) {
  let targetRef = useRef<HTMLDivElement | null>(null)
  let pendingRowsRef = useRef<Row[]>([])
  let subRootRef = useRef<Root | null>(null)

  let clearSubRoot = () => {
    if (subRootRef.current) {
      let r = subRootRef.current
      subRootRef.current = null
      flushSync(() => r.unmount())
    }
    if (targetRef.current) targetRef.current.innerHTML = ''
    pendingRowsRef.current = []
  }

  return (
    <div className="container">
      <div className="jumbotron">
        <h1>React Hydration</h1>
        <button
          id="prepareHydrate"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            clearSubRoot()
            pendingRowsRef.current = get1000Rows()
            if (targetRef.current) {
              targetRef.current.innerHTML = buildHydrationHTML(pendingRowsRef.current)
            }
          }}
        >
          Prepare 1,000 SSR rows
        </button>
        <button
          id="runHydrate"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            if (!targetRef.current) return
            flushSync(() => {
              subRootRef.current = hydrateRoot(
                targetRef.current!,
                <HydrateTable rows={pendingRowsRef.current} />,
              )
            })
          }}
        >
          Hydrate 1,000 rows
        </button>
        <button id="clearHydrate" className="btn btn-primary" type="button" onClick={clearSubRoot}>
          Clear
        </button>
        <button
          id="switchToTable"
          className="btn btn-primary"
          type="button"
          onClick={() => {
            clearSubRoot()
            onSwitchToTable()
          }}
        >
          Switch to Table
        </button>
      </div>
      <div id="hydrate-target" ref={targetRef} />
    </div>
  )
}

function App() {
  let [rows, setRows] = useState<Row[]>([])
  let [selected, setSelected] = useState<number | null>(null)
  let [view, setView] = useState<
    'table' | 'dashboard' | 'components' | 'mixins' | 'context' | 'hydrate'
  >('table')

  let run = () => {
    setRows(get1000Rows())
    setSelected(null)
  }

  let runLots = () => {
    setRows(get10000Rows())
    setSelected(null)
  }

  let add = () => {
    setRows((current) => [...current, ...get1000Rows()])
  }

  let update = () => {
    setRows((current) => updatedEvery10thRow(current))
  }

  let clear = () => {
    setRows([])
    setSelected(null)
  }

  let swap = () => {
    setRows((current) => swapRows(current))
  }

  let removeRow = (id: number) => {
    setRows((current) => remove(current, id))
  }

  let sortAsc = () => {
    setRows((current) => sortRows(current, true))
  }

  let sortDesc = () => {
    setRows((current) => sortRows(current, false))
  }

  let prepend100 = () => {
    setRows((current) => [...get100Rows(), ...current])
  }

  let doFilterHalf = () => {
    setRows((current) => filterHalf(current))
  }

  let switchToDashboard = () => {
    setView('dashboard')
  }

  let switchToTable = () => {
    setView('table')
  }

  if (view === 'dashboard') {
    return <Dashboard onSwitchToTable={switchToTable} />
  }
  if (view === 'components') {
    return <ComponentsView onSwitchToTable={switchToTable} />
  }
  if (view === 'mixins') {
    return <MixinsView onSwitchToTable={switchToTable} />
  }
  if (view === 'context') {
    return <ContextView onSwitchToTable={switchToTable} />
  }
  if (view === 'hydrate') {
    return <HydrateView onSwitchToTable={switchToTable} />
  }

  return (
    <div className="container">
      <div className="jumbotron">
        <div className="row">
          <div className="col-md-6">
            <h1>React</h1>
          </div>
          <div className="col-md-6">
            <div className="row">
              <div className="col-sm-6 smallpad">
                <button id="run" className="btn btn-primary btn-block" type="button" onClick={run}>
                  Create 1,000 rows
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="runlots"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={runLots}
                >
                  Create 10,000 rows
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button id="add" className="btn btn-primary btn-block" type="button" onClick={add}>
                  Append 1,000 rows
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="update"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={update}
                >
                  Update every 10th row
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="clear"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={clear}
                >
                  Clear
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="swaprows"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={swap}
                >
                  Swap Rows
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="sortasc"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={sortAsc}
                >
                  Sort Ascending
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="sortdesc"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={sortDesc}
                >
                  Sort Descending
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="prepend100"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={prepend100}
                >
                  Prepend 100 rows
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="filterHalf"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={doFilterHalf}
                >
                  Filter half
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="switchToDashboard"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={switchToDashboard}
                >
                  Switch to Dashboard
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="switchToComponents"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={() => setView('components')}
                >
                  Switch to Components
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="switchToMixins"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={() => setView('mixins')}
                >
                  Switch to Mixins
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="switchToContext"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={() => setView('context')}
                >
                  Switch to Context
                </button>
              </div>
              <div className="col-sm-6 smallpad">
                <button
                  id="switchToHydrate"
                  className="btn btn-primary btn-block"
                  type="button"
                  onClick={() => setView('hydrate')}
                >
                  Switch to Hydrate
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <table className="table table-hover table-striped test-data">
        <tbody>
          {rows.map((row) => {
            let rowId = row.id
            return (
              <tr key={rowId} className={selected === rowId ? 'danger' : ''}>
                <td className="col-md-1">{rowId}</td>
                <td className="col-md-4">
                  <a
                    href="#"
                    onClick={(event) => {
                      event.preventDefault()
                      setSelected(rowId)
                    }}
                  >
                    {row.label}
                  </a>
                </td>
                <td className="col-md-1">
                  <a
                    href="#"
                    onClick={(event) => {
                      event.preventDefault()
                      removeRow(rowId)
                    }}
                  >
                    <span className="glyphicon glyphicon-remove" aria-hidden="true" />
                  </a>
                </td>
                <td className="col-md-6" />
              </tr>
            )
          })}
        </tbody>
      </table>
      <span className="preloadicon glyphicon glyphicon-remove" aria-hidden="true" />
    </div>
  )
}

let el = document.getElementById('app')!
let root = createRoot(el)
root.render(<App />)
