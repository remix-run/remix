import {
  ACTIVITIES,
  CHART_DATA,
  CHECKBOX_LABELS,
  DROPDOWN_ACTIONS,
  METRIC_CARDS,
  RADIO_LABELS,
  buildData,
  get1000Rows,
  get10000Rows,
  remove,
  sortRows,
  swapRows,
  updatedEvery10thRow,
} from '../shared.ts'
import type { Row } from '../shared.ts'
import { css, on } from '@remix-run/component'
import type { Handle } from '@remix-run/component'

export function MetricCard(
  handle: Handle<{ id: number; label: string; value: string; change: string }>,
) {
  let selected = false
  let hovered = false

  return () => {
    let { label, value, change } = handle.props

    return (
      <div
        class={`metric-card ${selected ? 'selected' : ''}`}
        tabIndex={0}
        mix={[
          css({
            backgroundColor: hovered ? '#f5f5f5' : '#fff',
            transform: hovered && !selected ? 'translateY(-2px)' : 'translateY(0)',
            transition: 'all 0.2s',
            padding: '20px',
            border: '1px solid #ddd',
            borderRadius: '8px',
            cursor: 'pointer',
            boxShadow: selected ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)',
            '&:focus': {
              outline: '2px solid #222',
              outlineOffset: '2px',
            },
          }),
          on('click', () => {
            selected = !selected
            handle.update()
          }),
          on('mouseenter', () => {
            hovered = true
            handle.update()
          }),
          on('mouseleave', () => {
            hovered = false
            handle.update()
          }),
        ]}
      >
        <div mix={css({ fontSize: '14px', color: '#666', marginBottom: '8px' })}>{label}</div>
        <div mix={css({ fontSize: '24px', fontWeight: 'bold', marginBottom: '4px' })}>{value}</div>
        <div mix={css({ fontSize: '12px', color: change.startsWith('+') ? '#28a745' : '#dc3545' })}>
          {change}
        </div>
      </div>
    )
  }
}

export function ChartBar(handle: Handle<{ value: number; index: number }>) {
  let hovered = false

  return () => (
    <div
      class="chart-bar"
      tabIndex={0}
      mix={[
        css({
          height: `${handle.props.value}%`,
          backgroundColor: hovered ? '#286090' : '#337ab7',
          width: '30px',
          margin: '0 2px',
          cursor: 'pointer',
          transition: 'all 0.2s',
          opacity: hovered ? 0.9 : 1,
          transform: hovered ? 'scaleY(1.1)' : 'scaleY(1)',
          '&:focus': {
            outline: '2px solid #222',
            outlineOffset: '2px',
          },
        }),
        on('click', () => {}),
        on('mouseenter', () => {
          hovered = true
          handle.update()
        }),
        on('mouseleave', () => {
          hovered = false
          handle.update()
        }),
      ]}
    />
  )
}

export function ActivityItem(
  handle: Handle<{ id: number; title: string; time: string; icon: string }>,
) {
  let read = false
  let hovered = false

  return () => {
    let { title, time, icon } = handle.props

    return (
      <li
        class={`activity-item ${read ? 'read' : ''}`}
        mix={[
          css({
            padding: '12px',
            borderBottom: '1px solid #eee',
            cursor: 'pointer',
            backgroundColor: hovered ? '#f5f5f5' : read ? 'rgba(245, 245, 245, 0.6)' : '#fff',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
          }),
          on('click', () => {
            read = !read
            handle.update()
          }),
          on('mouseenter', () => {
            hovered = true
            handle.update()
          }),
          on('mouseleave', () => {
            hovered = false
            handle.update()
          }),
        ]}
      >
        <span
          mix={css({
            width: '32px',
            height: '32px',
            borderRadius: '50%',
            backgroundColor: '#337ab7',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 'bold',
          })}
        >
          {icon}
        </span>
        <div mix={css({ flex: 1 })}>
          <div mix={css({ fontWeight: read ? 'normal' : 'bold' })}>{title}</div>
          <div mix={css({ fontSize: '12px', color: '#666' })}>{time}</div>
        </div>
      </li>
    )
  }
}

export function DropdownMenu(handle: Handle<{ rowId: number }>) {
  let open = false
  let hovered = false

  return () => (
    <div mix={css({ position: 'relative', display: 'inline-block' })}>
      <button
        class="btn btn-primary"
        mix={[
          css({
            padding: '4px 8px',
            fontSize: '12px',
            backgroundColor: hovered ? '#286090' : '#337ab7',
            '&:focus': {
              outline: '2px solid #222',
              outlineOffset: '2px',
            },
          }),
          on('click', (e: any) => {
            e.stopPropagation()
            open = !open
            handle.update()
          }),
          on('mouseenter', () => {
            hovered = true
            handle.update()
          }),
          on('mouseleave', () => {
            hovered = false
            handle.update()
          }),
        ]}
      >
        ⋮
      </button>
      {open && (
        <div
          mix={[
            css({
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
            }),
            on('mouseleave', () => {
              open = false
              handle.update()
            }),
          ]}
        >
          {DROPDOWN_ACTIONS.map((action, idx) => (
            <div
              key={idx}
              mix={[
                css({
                  padding: '8px 12px',
                  cursor: 'pointer',
                  borderBottom: idx < DROPDOWN_ACTIONS.length - 1 ? '1px solid #eee' : 'none',
                  '&:hover': {
                    backgroundColor: '#f5f5f5',
                  },
                }),
                on('click', (e: any) => {
                  e.stopPropagation()
                  open = false
                  handle.update()
                }),
              ]}
            >
              {action}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function DashboardTableRow(handle: Handle<{ row: Row }>) {
  let hovered = false
  let selected = false

  return () => {
    let { row } = handle.props
    let cellCss = css({ padding: '12px', borderTop: '1px solid #ddd' })

    return (
      <tr
        class={selected ? 'danger' : ''}
        mix={[
          css({
            backgroundColor: hovered ? '#f5f5f5' : '#fff',
            cursor: 'pointer',
          }),
          on('click', () => {
            selected = !selected
            handle.update()
          }),
          on('mouseenter', () => {
            hovered = true
            handle.update()
          }),
          on('mouseleave', () => {
            hovered = false
            handle.update()
          }),
        ]}
      >
        <td mix={cellCss}>{row.id}</td>
        <td mix={cellCss}>{row.label}</td>
        <td mix={cellCss}>
          <span mix={css({ color: '#28a745' })}>Active</span>
        </td>
        <td mix={cellCss}>${(row.id * 10.5).toFixed(2)}</td>
        <td mix={cellCss}>
          <DropdownMenu rowId={row.id} />
        </td>
      </tr>
    )
  }
}

export function SearchInput(handle: Handle) {
  let value = ''
  let focused = false

  return () => (
    <input
      type="text"
      placeholder="Search..."
      value={value}
      mix={[
        css({
          padding: '8px 12px',
          border: `1px solid ${focused ? '#337ab7' : '#ddd'}`,
          borderRadius: '4px',
          fontSize: '14px',
          width: '300px',
          outline: focused ? '2px solid #337ab7' : 'none',
          outlineOffset: '2px',
        }),
        on('input', (e: any) => {
          value = e.target.value
          handle.update()
        }),
        on('focus', () => {
          focused = true
          handle.update()
        }),
        on('blur', () => {
          focused = false
          handle.update()
        }),
      ]}
    />
  )
}

export function FormWidgets(handle: Handle) {
  let selectValue = 'option1'
  let checkboxValues = new Set<string>()
  let radioValue = 'radio1'
  let toggleValue = false
  let progressValue = 45

  return () => (
    <div mix={css({ padding: '20px', backgroundColor: '#f9f9f9', borderRadius: '8px' })}>
      <h3 mix={css({ marginTop: 0, marginBottom: '16px' })}>Settings</h3>
      <div mix={css({ marginBottom: '16px' })}>
        <label mix={css({ display: 'block', marginBottom: '4px', fontSize: '14px' })}>
          Select Option
        </label>
        <select
          value={selectValue}
          mix={[
            css({
              padding: '6px 12px',
              border: '1px solid #ddd',
              borderRadius: '4px',
              fontSize: '14px',
              width: '100%',
              '&:focus': {
                borderColor: '#337ab7',
                outline: '2px solid #337ab7',
                outlineOffset: '2px',
              },
            }),
            on('change', (e: any) => {
              selectValue = e.target.value
              handle.update()
            }),
          ]}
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
          mix={css({ marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' })}
        >
          <input
            type="checkbox"
            id={`checkbox-${idx}`}
            checked={checkboxValues.has(`checkbox-${idx}`)}
            mix={[
              css({
                '&:focus': {
                  outline: '2px solid #337ab7',
                  outlineOffset: '2px',
                },
              }),
              on('change', (e: any) => {
                if (e.target.checked) {
                  checkboxValues.add(`checkbox-${idx}`)
                } else {
                  checkboxValues.delete(`checkbox-${idx}`)
                }
                handle.update()
              }),
            ]}
          />
          <label for={`checkbox-${idx}`} mix={css({ fontSize: '14px', cursor: 'pointer' })}>
            {label}
          </label>
        </div>
      ))}
      <div mix={css({ marginBottom: '16px' })}>
        {RADIO_LABELS.map((label, idx) => (
          <label key={idx} mix={css({ display: 'block', marginBottom: '8px', cursor: 'pointer' })}>
            <input
              type="radio"
              name="radio-group"
              value={`radio${idx + 1}`}
              checked={radioValue === `radio${idx + 1}`}
              mix={[
                css({
                  marginRight: '8px',
                  '&:focus': {
                    outline: '2px solid #337ab7',
                    outlineOffset: '2px',
                  },
                }),
                on('change', (e: any) => {
                  radioValue = e.target.value
                  handle.update()
                }),
              ]}
            />
            {label}
          </label>
        ))}
      </div>
      <div mix={css({ marginBottom: '16px' })}>
        <label mix={css({ display: 'block', marginBottom: '4px', fontSize: '14px' })}>
          Toggle Switch
        </label>
        <label
          mix={css({
            display: 'inline-block',
            position: 'relative',
            width: '50px',
            height: '24px',
            cursor: 'pointer',
          })}
        >
          <input
            type="checkbox"
            checked={toggleValue}
            mix={[
              css({
                opacity: 0,
                width: 0,
                height: 0,
                '&:focus': {
                  outline: '2px solid #222',
                  outlineOffset: '2px',
                },
              }),
              on('change', (e: any) => {
                toggleValue = e.target.checked
                handle.update()
              }),
            ]}
          />
          <span
            mix={css({
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: toggleValue ? '#337ab7' : '#ccc',
              borderRadius: '24px',
              transition: 'background-color 0.3s',
            })}
          >
            <span
              mix={css({
                position: 'absolute',
                height: '18px',
                width: '18px',
                left: '3px',
                bottom: '3px',
                backgroundColor: '#fff',
                borderRadius: '50%',
                transition: 'transform 0.3s',
                transform: toggleValue ? 'translateX(26px)' : 'translateX(0)',
              })}
            />
          </span>
        </label>
      </div>
      <div>
        <label mix={css({ display: 'block', marginBottom: '4px', fontSize: '14px' })}>
          Progress Bar
        </label>
        <div
          mix={css({
            width: '100%',
            height: '24px',
            backgroundColor: '#eee',
            borderRadius: '4px',
            overflow: 'hidden',
            position: 'relative',
          })}
        >
          <div
            mix={css({
              width: `${progressValue}%`,
              height: '100%',
              backgroundColor: '#337ab7',
              transition: 'width 0.3s',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontSize: '12px',
            })}
          >
            {progressValue}%
          </div>
        </div>
      </div>
    </div>
  )
}

export function Dashboard(handle: Handle<{ onSwitchToTable: () => void; initialRows?: Row[] }>) {
  let dashboardRows = handle.props.initialRows ?? buildData(300)

  let sortDashboardAsc = () => {
    dashboardRows = sortRows(dashboardRows, true)
    handle.update()
  }

  let sortDashboardDesc = () => {
    dashboardRows = sortRows(dashboardRows, false)
    handle.update()
  }

  let headerCellCss = css({
    padding: '12px',
    textAlign: 'left',
    borderBottom: '2px solid #ddd',
  })

  return () => (
    <div class="container" mix={css({ maxWidth: '1400px' })}>
      <div
        mix={css({
          display: 'flex',
          marginBottom: '20px',
          alignItems: 'center',
          justifyContent: 'space-between',
        })}
      >
        <h1 mix={css({ margin: 0 })}>Dashboard</h1>
        <button
          id="switchToTable"
          class="btn btn-primary"
          type="button"
          mix={[
            css({
              '&:focus': {
                outline: '2px solid #222',
                outlineOffset: '2px',
              },
            }),
            on('click', handle.props.onSwitchToTable),
          ]}
        >
          Switch to Table
        </button>
      </div>

      <div mix={css({ display: 'flex', gap: '20px', marginBottom: '20px' })}>
        <div mix={css({ flex: 1, display: 'flex', gap: '16px' })}>
          {METRIC_CARDS.map((card) => (
            <MetricCard key={card.id} {...card} />
          ))}
        </div>
      </div>

      <div
        mix={css({
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '20px',
          marginBottom: '20px',
        })}
      >
        <div
          mix={css({
            padding: '20px',
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
          })}
        >
          <h3 mix={css({ marginTop: 0, marginBottom: '16px' })}>Sales Performance</h3>
          <div
            mix={css({
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-around',
              height: '200px',
              padding: '20px 0',
            })}
          >
            {CHART_DATA.map((value, index) => (
              <ChartBar key={index} value={value} index={index} />
            ))}
          </div>
        </div>

        <div
          mix={css({
            padding: '20px',
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
          })}
        >
          <h3 mix={css({ marginTop: 0, marginBottom: '16px' })}>Recent Activity</h3>
          <ul
            mix={css({
              listStyle: 'none',
              padding: 0,
              margin: 0,
              maxHeight: '200px',
              overflowY: 'auto',
            })}
          >
            {ACTIVITIES.map((activity) => (
              <ActivityItem key={activity.id} {...activity} />
            ))}
          </ul>
        </div>
      </div>

      <div mix={css({ marginBottom: '20px' })}>
        <div
          mix={css({
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '12px',
          })}
        >
          <div mix={css({ display: 'flex', alignItems: 'center', gap: '12px' })}>
            <h3 mix={css({ margin: 0 })}>Dashboard Items</h3>
            <button
              id="sortDashboardAsc"
              class="btn btn-primary"
              type="button"
              mix={[css({ padding: '4px 8px', fontSize: '12px' }), on('click', sortDashboardAsc)]}
            >
              Sort ↑
            </button>
            <button
              id="sortDashboardDesc"
              class="btn btn-primary"
              type="button"
              mix={[css({ padding: '4px 8px', fontSize: '12px' }), on('click', sortDashboardDesc)]}
            >
              Sort ↓
            </button>
          </div>
          <SearchInput />
        </div>
        <div
          mix={css({
            backgroundColor: '#fff',
            border: '1px solid #ddd',
            borderRadius: '8px',
            overflow: 'hidden',
          })}
        >
          <table mix={css({ width: '100%', borderCollapse: 'collapse' })}>
            <thead>
              <tr mix={css({ backgroundColor: '#f5f5f5' })}>
                <th mix={headerCellCss}>ID</th>
                <th mix={headerCellCss}>Label</th>
                <th mix={headerCellCss}>Status</th>
                <th mix={headerCellCss}>Value</th>
                <th mix={headerCellCss}>Actions</th>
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

export function TableView(handle: Handle<{ initialRows?: Row[] }>) {
  let rows: Row[] = handle.props.initialRows ?? []
  let selected: number | null = null
  let view: 'table' | 'dashboard' = 'table'

  let setRows = (newRows: Row[]) => {
    rows = newRows
    handle.update()
  }

  let setSelected = (newSelected: number | null) => {
    selected = newSelected
    handle.update()
  }

  let switchToDashboard = () => {
    view = 'dashboard'
    handle.update()
  }

  let switchToTable = () => {
    view = 'table'
    handle.update()
  }

  return () => {
    if (view === 'dashboard') {
      return <Dashboard onSwitchToTable={switchToTable} />
    }

    return (
      <div class="container">
        <div class="jumbotron">
          <div class="row">
            <div class="col-md-6">
              <h1>Remix CSS</h1>
            </div>
            <div class="col-md-6">
              <div class="row">
                <div class="col-sm-6 smallpad">
                  <button
                    id="run"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        rows = get1000Rows()
                        selected = null
                        handle.update()
                      }),
                    ]}
                  >
                    Create 1,000 rows
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="runlots"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        rows = get10000Rows()
                        selected = null
                        handle.update()
                      }),
                    ]}
                  >
                    Create 10,000 rows
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="add"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        setRows([...rows, ...get1000Rows()])
                      }),
                    ]}
                  >
                    Append 1,000 rows
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="update"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        setRows(updatedEvery10thRow(rows))
                      }),
                    ]}
                  >
                    Update every 10th row
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="clear"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        rows = []
                        selected = null
                        handle.update()
                      }),
                    ]}
                  >
                    Clear
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="swaprows"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        setRows(swapRows(rows))
                      }),
                    ]}
                  >
                    Swap Rows
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="sortasc"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        setRows(sortRows(rows, true))
                      }),
                    ]}
                  >
                    Sort Ascending
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="sortdesc"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[
                      on('click', () => {
                        setRows(sortRows(rows, false))
                      }),
                    ]}
                  >
                    Sort Descending
                  </button>
                </div>
                <div class="col-sm-6 smallpad">
                  <button
                    id="switchToDashboard"
                    class="btn btn-primary btn-block"
                    type="button"
                    mix={[on('click', switchToDashboard)]}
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
            {rows.map((row) => {
              let rowId = row.id
              return (
                <tr key={rowId} class={selected === rowId ? 'danger' : ''}>
                  <td class="col-md-1">{rowId}</td>
                  <td class="col-md-4">
                    <a
                      href="#"
                      mix={[
                        on('click', (event) => {
                          event.preventDefault()
                          setSelected(rowId)
                        }),
                      ]}
                    >
                      {row.label}
                    </a>
                  </td>
                  <td class="col-md-1">
                    <a
                      href="#"
                      mix={[
                        on('click', (event) => {
                          event.preventDefault()
                          setRows(remove(rows, rowId))
                        }),
                      ]}
                    >
                      <span class="glyphicon glyphicon-remove" aria-hidden="true" />
                    </a>
                  </td>
                  <td class="col-md-6" />
                </tr>
              )
            })}
          </tbody>
        </table>
        <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true" />
      </div>
    )
  }
}
