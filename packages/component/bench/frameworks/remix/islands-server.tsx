import type { Handle } from '@remix-run/component'
import { renderToString } from '@remix-run/component/server'
import {
  ACTIVITIES,
  CHART_DATA,
  METRIC_CARDS,
  splitHeadAndBody,
  wrapHydrateDocument,
} from '../shared.ts'
import type { Row } from '../shared.ts'
import { DropdownMenu, FormWidgets, MetricCard, SearchInput } from './islands-entries.tsx'

function StaticChartBar(handle: Handle<{ value: number }>) {
  return () => (
    <div
      class="chart-bar"
      style={{
        height: `${handle.props.value}%`,
        backgroundColor: '#337ab7',
        width: '30px',
        margin: '0 2px',
        cursor: 'pointer',
        transition: 'all 0.2s',
        opacity: 1,
        transform: 'scaleY(1)',
      }}
      tabIndex={0}
    />
  )
}

function StaticActivityItem(
  handle: Handle<{ id: number; title: string; time: string; icon: string }>,
) {
  return () => {
    let { title, time, icon } = handle.props
    return (
      <li
        class="activity-item "
        style={{
          padding: '12px',
          borderBottom: '1px solid #eee',
          cursor: 'pointer',
          backgroundColor: '#fff',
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
          <div style={{ fontWeight: 'bold' }}>{title}</div>
          <div style={{ fontSize: '12px', color: '#666' }}>{time}</div>
        </div>
      </li>
    )
  }
}

function StaticDashboardTableRow(handle: Handle<{ row: Row }>) {
  return () => {
    let { row } = handle.props
    return (
      <tr
        class=""
        style={{
          backgroundColor: '#fff',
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
}

function IslandsDashboard(handle: Handle<{ rows: Row[] }>) {
  return () => {
    let { rows } = handle.props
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
          <button id="switchToTable" class="btn btn-primary" type="button">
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
                <StaticChartBar key={index} value={value} />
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
                <StaticActivityItem key={activity.id} {...activity} />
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
                style={{ padding: '4px 8px', fontSize: '12px' }}
              >
                Sort ↑
              </button>
              <button
                id="sortDashboardDesc"
                class="btn btn-primary"
                type="button"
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
                  <th
                    style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}
                  >
                    ID
                  </th>
                  <th
                    style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}
                  >
                    Label
                  </th>
                  <th
                    style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}
                  >
                    Status
                  </th>
                  <th
                    style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}
                  >
                    Value
                  </th>
                  <th
                    style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #ddd' }}
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <StaticDashboardTableRow key={row.id} row={row} />
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <FormWidgets />
      </div>
    )
  }
}

export async function renderHydratePage(rows: Row[]): Promise<string> {
  let html = await renderToString(<IslandsDashboard rows={rows} />)
  let { headHtml, bodyHtml } = splitHeadAndBody(html)
  return wrapHydrateDocument({
    title: 'Remix Islands Hydrate Benchmark',
    headHtml,
    bodyHtml,
    rows,
    scriptSrc: '/remix/dist/hydrate-islands.js',
  })
}
